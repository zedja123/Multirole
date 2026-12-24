const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const e = (text: string | number) => String(text).replace(/[&<>"']/g, (c) => escapes[c]!);
