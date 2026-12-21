// Optional Home Assistant font loader. npm run build emits assets/fonts/fonts.js.
const stylesheetId = "harborline-local-fonts";
if (!document.getElementById(stylesheetId)) {
    const link = document.createElement("link");
    link.id = stylesheetId;
    link.rel = "stylesheet";
    link.href = new URL("./fonts.css", import.meta.url).href;
    document.head.append(link);
}
export {};
