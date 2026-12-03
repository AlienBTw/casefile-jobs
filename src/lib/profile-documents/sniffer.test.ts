import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { PROFILE_DOCUMENT_MAX_BYTES } from "./constants";
import { defaultTitleFromFileName, sanitizeOriginalFileName, sniffProfileDocument } from "./sniffer";

describe("sniffProfileDocument", () => {
  it("accepts PDF, PNG, JPEG, and valid DOCX archives by magic bytes", () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj");
    expect(sniffProfileDocument(pdf)).toEqual({
      ok: true,
      type: { mimeType: "application/pdf", ext: "pdf" },
    });

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    expect(sniffProfileDocument(png)).toEqual({
      ok: true,
      type: { mimeType: "image/png", ext: "png" },
    });

    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(sniffProfileDocument(jpg)).toEqual({
      ok: true,
      type: { mimeType: "image/jpeg", ext: "jpg" },
    });

    const docx = zipSync({
      "[Content_Types].xml": new TextEncoder().encode("<Types></Types>"),
      "word/document.xml": new TextEncoder().encode("<w:document></w:document>"),
    });
    expect(sniffProfileDocument(docx)).toEqual({
      ok: true,
      type: {
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ext: "docx",
      },
    });
  });

  it("rejects empty, oversized, spoofed HTML/SVG/EXE, and plain ZIP files", () => {
    expect(sniffProfileDocument(new Uint8Array(0)).ok).toBe(false);

    const oversized = new Uint8Array(PROFILE_DOCUMENT_MAX_BYTES + 1);
    oversized.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const overResult = sniffProfileDocument(oversized);
    expect(overResult.ok).toBe(false);
    if (!overResult.ok) expect(overResult.error).toContain("8 MB");

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(sniffProfileDocument(svg).ok).toBe(false);

    const html = new TextEncoder().encode("<!doctype html><html><body>hi</body></html>");
    expect(sniffProfileDocument(html).ok).toBe(false);

    const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00]);
    expect(sniffProfileDocument(exe).ok).toBe(false);

    const plainZip = zipSync({ "hello.txt": new TextEncoder().encode("not a docx") });
    expect(sniffProfileDocument(plainZip).ok).toBe(false);
  });
});

describe("sanitizeOriginalFileName", () => {
  it("strips path traversal, NUL bytes, and unsafe characters", () => {
    expect(sanitizeOriginalFileName("../../etc/passwd\0.pdf", "pdf")).toBe("passwd.pdf");
    expect(sanitizeOriginalFileName("..\\..\\secret\\file:name?.png", "png")).toBe("file name .png");
    expect(sanitizeOriginalFileName(". foo.pdf", "pdf")).toBe("foo.pdf");
    expect(sanitizeOriginalFileName("...", "pdf")).toBe("document.pdf");
    expect(sanitizeOriginalFileName("", "docx")).toBe("document.docx");
  });

  it("derives a clean default title", () => {
    expect(defaultTitleFromFileName("University_Diploma-2025.pdf")).toBe("University Diploma 2025");
    expect(defaultTitleFromFileName(".pdf")).toBe("Supporting document");
  });
});
