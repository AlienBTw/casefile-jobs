import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { ApplicationStatus, DocumentKind, EmailDirection, SentVia } from "@/generated/prisma/enums";
import { unitsSchema } from "@/lib/application-data";
import { emailAddresses, emailParts } from "@/lib/application-email";
import { isDesktopApp } from "@/lib/desktop";
import { messageDraftSchema } from "@/lib/message-draft";
import { resolveFileName } from "@/lib/file-name";
import { renderPdf } from "@/lib/pdf/render";
import { prisma } from "@/lib/prisma";
import { loadProfileName } from "@/lib/profile-data";
import { formatDocumentBytes, GMAIL_MAX_MESSAGE_BYTES } from "@/lib/profile-documents/constants";
import { documentDownloadFileName } from "@/lib/profile-documents/data";
import { readDocumentBytes } from "@/lib/profile-documents/storage";
import { loadSettings } from "@/lib/settings-data";
import { applyStatusChange } from "@/lib/status-changes";

import { loadGoogleAccount } from "./account";
import { GoogleError } from "./errors";
import { sendMail } from "./gmail";
import { fromLine, type Attachment } from "./mime";

// Sending through Gmail (E15-2): the application's email with its PDFs, and
// answers to employers in their thread. Each send is asked for by the user;
// nothing goes out on its own.

const PRINTED = [
  { kind: DocumentKind.RESUME, path: "resume" },
  { kind: DocumentKind.COVER_LETTER, path: "letter" },
] as const;

/** "Jane Doe <jane@gmail.com>", from the profile's name and the account. */
async function sender(address: string): Promise<string> {
  return fromLine(await loadProfileName(), address);
}

export type SentApplication = { threadId: string; eventId: string | null; attachments: string[] };

/**
 * Sends the application's email from the connected account, with the
 * tailored resume and cover letter attached, keeps the thread to watch for
 * replies, and moves a draft to Sent.
 */
export async function sendApplicationEmail(applicationId: string): Promise<SentApplication> {
  const account = await loadGoogleAccount();
  if (!account) throw new GoogleError("not-connected", "Connect your Google account in Settings → Google first.");
  const application = await prisma.application.findUnique({
    where: { id: applicationId },
    include: {
      documents: { select: { kind: true, units: true } },
      attachments: {
        orderBy: { createdAt: "asc" },
        select: {
          document: {
            select: { id: true, title: true, originalName: true, mimeType: true, storageKey: true },
          },
        },
      },
    },
  });
  if (!application) throw new GoogleError("unavailable", "That application no longer exists.");

  const units = unitsSchema.safeParse(application.documents.find((document) => document.kind === DocumentKind.EMAIL)?.units);
  if (!units.success) throw new GoogleError("unavailable", "Write the email first.");
  const { to, subject, body } = emailParts(units.data);
  if (emailAddresses(to).length === 0) throw new GoogleError("unavailable", "Add who it's to first: the posting doesn't give an address.");
  if (!subject.trim() || !body.trim()) throw new GoogleError("unavailable", "The email needs a subject and a message.");

  const [name, settings] = await Promise.all([loadProfileName(), loadSettings()]);
  const attachments: Attachment[] = [];
  for (const { kind, path } of PRINTED) {
    const hasDoc =
      application.documents.some((document) => document.kind === kind) ||
      (kind === DocumentKind.RESUME && (Boolean(application.groupResumeId) || application.frozenGroupResume !== null));
    if (!hasDoc) continue;
    attachments.push({
      fileName: resolveFileName(settings.fileNamePattern, { name, company: application.company, role: application.role, doc: kind, date: new Date() }),
      contentType: "application/pdf",
      data: await renderPdf(`/print/${path}/${applicationId}`),
    });
  }

  for (const { document: doc } of application.attachments) {
    const data = await readDocumentBytes(doc.storageKey);
    if (!data) {
      throw new GoogleError(
        "unavailable",
        `The attached document "${doc.title}" is missing from ${isDesktopApp() ? "the data folder on this computer" : "the server's data directory"}. Re-upload it on your profile or uncheck it on the Email tab.`,
      );
    }
    attachments.push({
      fileName: documentDownloadFileName(doc),
      contentType: doc.mimeType || "application/octet-stream",
      data,
    });
  }

  // Gmail caps total raw MIME message size at 25 MB (base64 + 76-char CRLF wrapping expands 57 bytes -> 78 bytes).
  const encodedBodyBytes = Math.ceil(Buffer.byteLength(body, "utf8") / 57) * 78 + 512;
  const estimatedMimeBytes =
    encodedBodyBytes +
    attachments.reduce((sum, file) => sum + Math.ceil(file.data.byteLength / 57) * 78 + 512, 0);
  if (estimatedMimeBytes > GMAIL_MAX_MESSAGE_BYTES) {
    throw new GoogleError(
      "unavailable",
      `The email and its attachments (${formatDocumentBytes(estimatedMimeBytes)} encoded) exceed Gmail's 25 MB limit. Uncheck one or more supporting documents on the Email tab and try again.`,
    );
  }

  const from = await sender(account.email);
  const sent = await sendMail({ from, to, subject, body, attachments });
  await prisma.$transaction([
    prisma.application.update({ where: { id: applicationId }, data: { emailThreadId: sent.threadId } }),
    prisma.emailMessage.upsert({
      where: { gmailId: sent.id },
      create: {
        gmailId: sent.id,
        threadId: sent.threadId,
        applicationId,
        direction: EmailDirection.OUTGOING,
        fromName: name.trim(),
        fromAddress: account.email.toLowerCase(),
        toAddress: to,
        subject,
        body,
        sentAt: new Date(),
        handledAt: new Date(),
      },
      update: {},
    }),
  ]);

  let eventId: string | null = null;
  if (application.status === ApplicationStatus.DRAFT) {
    const change = await applyStatusChange(prisma, applicationId, ApplicationStatus.SENT, new Date(), { sentVia: SentVia.GMAIL });
    if (change.outcome === "changed") eventId = change.event.id;
  }
  return { threadId: sent.threadId, eventId, attachments: attachments.map((file) => file.fileName) };
}

/** "Re: …", unless it already is. */
const replySubject = (subject: string) => (/^\s*(re|aw|sv|antw)\s*:/i.test(subject) ? subject.trim() : `Re: ${subject.trim()}`);

/** Sends the answer to an employer's mail in its thread, and marks the mail as answered. */
export async function sendReply(emailId: string, body: string): Promise<{ applicationId: string | null }> {
  const account = await loadGoogleAccount();
  if (!account) throw new GoogleError("not-connected", "Connect your Google account in Settings → Google first.");
  const email = await prisma.emailMessage.findUnique({ where: { id: emailId } });
  if (!email) throw new GoogleError("unavailable", "That email is no longer in Casefile Jobs.");
  if (!body.trim()) throw new GoogleError("unavailable", "Write the answer first.");
  if (/\[…\]|\[\.\.\.\]/.test(body)) throw new GoogleError("unavailable", "Fill in the parts marked […] first.");

  const to = email.fromName ? `${email.fromName.replace(/[<>"]/g, "")} <${email.fromAddress}>` : email.fromAddress;
  const subject = replySubject(email.subject);
  const sent = await sendMail(
    { from: await sender(account.email), to, subject, body, inReplyTo: email.messageId || undefined },
    { threadId: email.threadId },
  );
  await prisma.$transaction([
    prisma.emailMessage.update({ where: { id: emailId }, data: { handledAt: new Date(), replyDraft: "", replyGaps: [] } }),
    prisma.emailMessage.upsert({
      where: { gmailId: sent.id },
      create: {
        gmailId: sent.id,
        threadId: sent.threadId,
        applicationId: email.applicationId,
        direction: EmailDirection.OUTGOING,
        fromName: (await loadProfileName()).trim(),
        fromAddress: account.email.toLowerCase(),
        toAddress: to,
        subject,
        body,
        sentAt: new Date(),
        handledAt: new Date(),
      },
      update: {},
    }),
  ]);
  return { applicationId: email.applicationId };
}

/**
 * "Send reply" on a drafted message (E30-7, E30-8): in the application's
 * Gmail thread, as an answer to its latest mail, after the confirmation.
 * It's kept as sent mail, which restarts "Quiet for", and the draft goes.
 */
export async function sendApplicationMessage(applicationId: string): Promise<void> {
  const account = await loadGoogleAccount();
  if (!account) throw new GoogleError("not-connected", "Connect your Google account in Settings → Google first.");
  const application = await prisma.application.findUnique({ where: { id: applicationId }, select: { emailThreadId: true, messageDraft: true } });
  const draft = messageDraftSchema.safeParse(application?.messageDraft);
  if (!application || !draft.success) throw new GoogleError("unavailable", "There's no message to send. Draft it again.");
  if (!application.emailThreadId) throw new GoogleError("unavailable", "It went out without Gmail, so there's no thread to answer in. Copy it into your mail app instead.");
  const body = draft.data.body.trim();
  if (!body) throw new GoogleError("unavailable", "Write the message first.");
  if (/\[…\]|\[\.\.\.\]/.test(body)) throw new GoogleError("unavailable", "Fill in the parts marked […] first.");

  // Their latest mail, or else ours, in the thread.
  const thread = await prisma.emailMessage.findMany({ where: { threadId: application.emailThreadId }, orderBy: { sentAt: "desc" } });
  const latest = thread.find((email) => email.direction === EmailDirection.INCOMING) ?? thread[0];
  if (!latest) throw new GoogleError("unavailable", "The thread isn't in Casefile Jobs yet. Check for mail in the inbox first.");
  const to = latest.direction === EmailDirection.INCOMING ? (latest.fromName ? `${latest.fromName.replace(/[<>"]/g, "")} <${latest.fromAddress}>` : latest.fromAddress) : latest.toAddress;
  const subject = replySubject(latest.subject);
  const sent = await sendMail({ from: await sender(account.email), to, subject, body, inReplyTo: latest.messageId || undefined }, { threadId: application.emailThreadId });
  await prisma.$transaction([
    prisma.emailMessage.updateMany({ where: { threadId: application.emailThreadId, direction: EmailDirection.INCOMING, handledAt: null }, data: { handledAt: new Date() } }),
    prisma.emailMessage.upsert({
      where: { gmailId: sent.id },
      create: {
        gmailId: sent.id,
        threadId: sent.threadId,
        applicationId,
        direction: EmailDirection.OUTGOING,
        fromName: (await loadProfileName()).trim(),
        fromAddress: account.email.toLowerCase(),
        toAddress: to,
        subject,
        body,
        sentAt: new Date(),
        handledAt: new Date(),
      },
      update: {},
    }),
    prisma.application.update({ where: { id: applicationId }, data: { messageDraft: Prisma.DbNull } }),
  ]);
}
