export function downloadFile(contents, type, filename) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function tripFileName(name) {
  return name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").slice(0, 80).replace(/[. ]+$/, "") || "Trip";
}
