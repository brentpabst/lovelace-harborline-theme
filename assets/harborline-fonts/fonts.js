// Optional local font loader for Home Assistant.
if (!document.getElementById("harborline-local-fonts")) {
  const link = document.createElement("link");
  link.id = "harborline-local-fonts";
  link.rel = "stylesheet";
  link.href = new URL("./fonts.css", import.meta.url).href;
  document.head.append(link);
}
