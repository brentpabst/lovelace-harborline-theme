import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";

const loader = new URL("../assets/fonts/fonts.js", import.meta.url);

test("the checked-in browser loader matches a clean formatted build", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "harborline-theme-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));

  const compiler = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));
  const project = fileURLToPath(new URL("../tsconfig.json", import.meta.url));
  execFileSync(
    process.execPath,
    [compiler, "--project", project, "--outDir", outDir],
    {
      stdio: "inherit",
    },
  );

  assert.deepEqual(readdirSync(outDir), ["fonts.js"]);
  assert(
    existsSync(loader),
    "Missing assets/fonts/fonts.js; run npm run build.",
  );
  const generated = join(outDir, "fonts.js");
  const config = await resolveConfig(generated, {
    config: fileURLToPath(new URL("../.prettierrc.json", import.meta.url)),
    editorconfig: false,
  });
  assert.deepEqual(config, {}, "The build uses the default Prettier rules.");
  const formatted = await format(readFileSync(generated, "utf8"), {
    ...config,
    filepath: generated,
  });
  assert(
    readFileSync(loader).equals(Buffer.from(formatted)),
    "assets/fonts/fonts.js is stale or unformatted. Run npm run build and commit the generated file.",
  );
});

test("the browser module loads its sibling stylesheet once across resource versions", async (t) => {
  type Link = { id: string; rel: string; href: string };
  const links: Link[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      getElementById(id: string) {
        return links.find((link) => link.id === id) ?? null;
      },
      createElement(tag: string): Link {
        assert.equal(tag, "link");
        return { id: "", rel: "", href: "" };
      },
      head: {
        append(link: Link) {
          links.push(link);
        },
      },
    },
  });

  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  });

  for (const version of ["first", "second"]) {
    const resource = new URL(loader);
    resource.searchParams.set("v", version);
    await import(resource.href);
    assert.deepEqual(links, [
      {
        id: "harborline-local-fonts",
        rel: "stylesheet",
        href: new URL("./fonts.css", resource).href,
      },
    ]);
  }
});
