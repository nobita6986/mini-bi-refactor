import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import ts from "typescript";

const ROOT = path.resolve(import.meta.dirname, "../../..");

function loadVnDateFieldWithHarness() {
  const originalLoad = Module._load;
  const originalTs = Module._extensions[".ts"];
  const originalTsx = Module._extensions[".tsx"];

  let stateSlots = [];
  let cursor = 0;
  let dirty = false;

  const reactStub = {
    __esModule: true,
    useState(initial) {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setter = (next) => {
        const computed = typeof next === "function" ? next(stateSlots[idx]) : next;
        if (!Object.is(computed, stateSlots[idx])) {
          stateSlots[idx] = computed;
          dirty = true;
        }
      };
      return [stateSlots[idx], setter];
    },
  };

  const jsx = (type, props) => ({ type, props: props ?? {} });

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "react") return reactStub;
    if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (request.startsWith("@/")) {
      return originalLoad.call(this, path.join(ROOT, "src", request.slice(2)), parent, isMain);
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  for (const ext of [".ts", ".tsx"]) {
    Module._extensions[ext] = (mod, filename) => {
      const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
        fileName: filename,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
          allowImportingTsExtensions: true,
        },
      });
      mod._compile(compiled.outputText, filename);
    };
  }

  const mod = Module.createRequire(path.join(ROOT, "package.json"))(
    "./src/components/ui/vn-date-field.tsx",
  );

  return {
    ...mod,
    resetSlots() {
      stateSlots = [];
      cursor = 0;
    },
    render(props) {
      let tree = null;
      let guard = 0;
      do {
        dirty = false;
        cursor = 0;
        tree = mod.VnDateField(props);
      } while (dirty && guard++ < 5);
      return tree;
    },
    restore() {
      Module._load = originalLoad;
      Module._extensions[".ts"] = originalTs;
      Module._extensions[".tsx"] = originalTsx;
    },
  };
}

const harness = loadVnDateFieldWithHarness();
after(() => harness.restore());

test("VnDateField source never uses native input type=date", () => {
  const source = readFileSync(new URL("./vn-date-field.tsx", import.meta.url), "utf8");
  const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(codeOnly, /type="date"|type='date'/);
  assert.match(codeOnly, /type="text"/);
  assert.match(codeOnly, /inputMode="numeric"/);
  assert.match(codeOnly, /placeholder = "dd\/mm\/yyyy"/);
});

test("VnDateField renders strict dd/mm/yyyy text input with attributes", () => {
  harness.resetSlots();
  const el = harness.render({
    id: "filter-from",
    name: "from_date",
    value: "2026-09-07",
    onChange: () => {},
    ariaLabel: "Từ ngày",
    className: "field-class",
    "data-testid": "filter-from-input",
    required: true,
    title: "Chọn từ ngày",
  });
  assert.equal(el.type, "input");
  assert.equal(el.props.type, "text");
  assert.equal(el.props.inputMode, "numeric");
  assert.equal(el.props.placeholder, "dd/mm/yyyy");
  assert.equal(el.props.value, "07/09/2026");
  assert.equal(el.props.id, "filter-from");
  assert.equal(el.props.name, "from_date");
  assert.equal(el.props["aria-label"], "Từ ngày");
  assert.equal(el.props.className, "field-class");
  assert.equal(el.props["data-testid"], "filter-from-input");
  assert.equal(el.props.required, true);
  assert.equal(el.props.title, "Chọn từ ngày");

  harness.resetSlots();
  const emptyEl = harness.render({
    value: "",
    onChange: () => {},
    "aria-label": "Đến ngày",
  });
  assert.equal(emptyEl.props.value, "");
  assert.equal(emptyEl.props["aria-label"], "Đến ngày");
});

test("isWithinVnDateBounds enforces inclusive min/max ISO boundaries", () => {
  const { isWithinVnDateBounds } = harness;
  assert.equal(isWithinVnDateBounds("2026-05-10", "2026-05-01", "2026-05-31"), true);
  assert.equal(isWithinVnDateBounds("2026-05-01", "2026-05-01", "2026-05-31"), true);
  assert.equal(isWithinVnDateBounds("2026-05-31", "2026-05-01", "2026-05-31"), true);
  assert.equal(isWithinVnDateBounds("2026-04-30", "2026-05-01", "2026-05-31"), false);
  assert.equal(isWithinVnDateBounds("2026-06-01", "2026-05-01", "2026-05-31"), false);
  assert.equal(isWithinVnDateBounds("2026-06-01", undefined, undefined), true);
  assert.equal(isWithinVnDateBounds("2026-06-01", "", ""), true);
});

test("decideVnDateCommit handles VN/ISO input, zero-padding, clearing, required, min/max, and invalid revert", () => {
  const { decideVnDateCommit } = harness;
  assert.deepEqual(
    decideVnDateCommit({ draft: "4/12/2026", currentValue: "" }),
    { kind: "commit", iso: "2026-12-04", display: "04/12/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({ draft: "07/09/2026", currentValue: "" }),
    { kind: "commit", iso: "2026-09-07", display: "07/09/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({ draft: "2026-07-09", currentValue: "" }),
    { kind: "commit", iso: "2026-07-09", display: "09/07/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({ draft: "", currentValue: "2026-09-07", required: false }),
    { kind: "commit", iso: "", display: "" },
  );
  assert.deepEqual(
    decideVnDateCommit({ draft: "", currentValue: "2026-09-07", required: true }),
    { kind: "revert", display: "07/09/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({ draft: "31/02/2024", currentValue: "2026-09-07" }),
    { kind: "revert", display: "07/09/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({
      draft: "01/01/2026",
      currentValue: "2026-05-10",
      min: "2026-05-01",
      max: "2026-05-31",
    }),
    { kind: "revert", display: "10/05/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({
      draft: "15/06/2026",
      currentValue: "2026-05-10",
      min: "2026-05-01",
      max: "2026-05-31",
    }),
    { kind: "revert", display: "10/05/2026" },
  );
});

test("VnDateField interactive lifecycle: typing, Enter, blur revert, Escape, min/max, clear, and external value sync", () => {
  harness.resetSlots();
  let currentIso = "2026-09-07";
  const committed = [];
  let props = {
    value: currentIso,
    min: "2026-01-01",
    max: "2026-12-31",
    required: false,
    onChange: (iso) => {
      committed.push(iso);
      currentIso = iso;
      props = { ...props, value: iso };
    },
  };

  // Initial render formats ISO -> DD/MM/YYYY
  let el = harness.render(props);
  assert.equal(el.props.value, "07/09/2026");

  // Partial typing does not fire onChange
  el.props.onChange({ currentTarget: { value: "4/12/202" } });
  el = harness.render(props);
  assert.equal(el.props.value, "4/12/202");
  assert.deepEqual(committed, []);

  // Completing valid unpadded date commits ISO immediately, preserves draft while typing
  el.props.onChange({ currentTarget: { value: "4/12/2026" } });
  el = harness.render(props);
  assert.equal(el.props.value, "4/12/2026");
  assert.deepEqual(committed, ["2026-12-04"]);

  // Blur zero-pads display to DD/MM/YYYY without duplicate onChange
  el.props.onBlur();
  el = harness.render(props);
  assert.equal(el.props.value, "04/12/2026");
  assert.deepEqual(committed, ["2026-12-04"]);

  // Invalid date on blur reverts to synced ISO display
  el.props.onChange({ currentTarget: { value: "31/02/2026" } });
  el = harness.render(props);
  assert.equal(el.props.value, "31/02/2026");
  el.props.onBlur();
  el = harness.render(props);
  assert.equal(el.props.value, "04/12/2026");
  assert.deepEqual(committed, ["2026-12-04"]);

  // Escape reverts in-progress edit without committing
  el.props.onChange({ currentTarget: { value: "99/99" } });
  el = harness.render(props);
  el.props.onKeyDown({ key: "Escape", preventDefault: () => {} });
  el = harness.render(props);
  assert.equal(el.props.value, "04/12/2026");

  // Out-of-bounds date is rejected on change and reverted on Enter (preventDefault called)
  el.props.onChange({ currentTarget: { value: "01/01/2027" } });
  el = harness.render(props);
  assert.deepEqual(committed, ["2026-12-04"]);
  let prevented = false;
  el.props.onKeyDown({ key: "Enter", preventDefault: () => { prevented = true; } });
  el = harness.render(props);
  assert.equal(prevented, true);
  assert.equal(el.props.value, "04/12/2026");

  // Clearing optional field commits ""
  el.props.onChange({ currentTarget: { value: "" } });
  el = harness.render(props);
  assert.equal(el.props.value, "");
  assert.deepEqual(committed, ["2026-12-04", ""]);

  // External parent prop update syncs display
  currentIso = "2026-07-09";
  props = { ...props, value: currentIso, required: true };
  el = harness.render(props);
  assert.equal(el.props.value, "09/07/2026");

  // Clearing required field does not commit "" and reverts on blur
  el.props.onChange({ currentTarget: { value: "" } });
  el = harness.render(props);
  assert.equal(el.props.value, "");
  assert.deepEqual(committed, ["2026-12-04", ""]);
  el.props.onBlur();
  el = harness.render(props);
  assert.equal(el.props.value, "09/07/2026");
});
