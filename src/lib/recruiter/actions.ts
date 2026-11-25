"use server";

import { z } from "zod";

import { action } from "@/lib/action";
import { recruiterContactFinderJob } from "@/lib/jobs/recruiter-contact-finder";
import { startJob } from "@/lib/jobs/runner";

import { deleteAllRecruiterContacts, deleteRecruiterContacts, loadSavedRecruiterContacts } from "./contacts-data";

export const startFindRecruiterContacts = action(
  z.object({
    posting: z.string().trim().min(1).max(100_000),
    company: z.string().trim().max(300).default(""),
    postingUrl: z.string().trim().max(2000).optional(),
    domain: z.string().trim().max(300).optional(),
  }),
  async (input) => {
    const job = await startJob(recruiterContactFinderJob, input);
    return { jobId: job.id };
  },
);

export const fetchSavedRecruiterContacts = action(
  z.object({ company: z.string().trim().max(300).optional() }),
  async ({ company }) => loadSavedRecruiterContacts(company),
);

export const forgetRecruiterContacts = action(
  z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }),
  async ({ ids }) => ({ deleted: await deleteRecruiterContacts(ids) }),
);

export const forgetAllRecruiterContacts = action(z.object({}), async () => ({
  deleted: await deleteAllRecruiterContacts(),
}));
