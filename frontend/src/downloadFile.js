import { invoke, isTauri } from "@tauri-apps/api/core";

export async function downloadFile(contents, type, filename) {
  const file = new Blob([contents], { type });
  if (isTauri() && await invoke("native_schedule_export_available")) {
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    await invoke("save_schedule_file", { filename, encoded });
    return;
  }

  const url = URL.createObjectURL(file);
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
