// Stand-in for src/lib/pdfOcrRun.ts in node checks: no canvas, a fixed 4x4 "page image".
export const renderPdfPageForOcr = async () => ({ pixels: new Uint8ClampedArray(4 * 4 * 4).fill(255), width: 4, height: 4 })
