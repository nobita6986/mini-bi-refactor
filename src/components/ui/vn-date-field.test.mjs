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
  let refSlots = [];
  let effectSlots = [];
  let pendingEffects = [];
  let cleanupFns = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let dirty = false;

  let formListeners = new Map();
  let customValidity = "";
  let focusedCount = 0;

  const mockForm = {
    addEventListener(type, listener, useCapture) {
      formListeners.set(`${type}:${Boolean(useCapture)}`, listener);
    },
    removeEventListener(type, listener, useCapture) {
      const key = `${type}:${Boolean(useCapture)}`;
      if (formListeners.get(key) === listener) {
        formListeners.delete(key);
      }
    },
  };

  const mockInputEl = {
    form: mockForm,
    setCustomValidity(message) {
      customValidity = String(message ?? "");
    },
    focus() {
      focusedCount += 1;
    },
  };

  const reactStub = {
    __esModule: true,
    useId: () => ":vn-date-err:",
    useState(initial) {
      const idx = stateCursor++;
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
    useRef(initial) {
      const idx = refCursor++;
      if (!(idx in refSlots)) {
        refSlots[idx] = { current: initial };
      }
      return refSlots[idx];
    },
    useEffect(effect, deps) {
      const idx = effectCursor++;
      const prev = effectSlots[idx];
      const depsChanged =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (depsChanged) {
        pendingEffects.push({ idx, effect, deps });
      }
    },
  };

  const jsx = (type, props) => ({ type, props: props ?? {} });
  const lucideStub = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === "__esModule") return true;
        return (props) => jsx(`lucide:${String(prop)}`, props);
      },
    },
  );

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "react") return reactStub;
    if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (request === "lucide-react") return lucideStub;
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

  function collectNodes(node, out = []) {
    if (!node || typeof node !== "object") return out;
    out.push(node);
    const ch = node.props?.children;
    if (Array.isArray(ch)) {
      for (const item of ch) collectNodes(item, out);
    } else if (ch && typeof ch === "object") {
      collectNodes(ch, out);
    }
    return out;
  }

  function extractElements(tree) {
    const allNodes = collectNodes(tree);
    const input = allNodes.find((c) => c?.type === "input") ?? null;
    const errorEl = allNodes.find((c) => c?.type === "p") ?? null;
    return { wrapper: tree, input, errorEl, allNodes };
  }

  return {
    ...mod,
    resetSlots() {
      for (const cleanup of cleanupFns) {
        if (typeof cleanup === "function") cleanup();
      }
      stateSlots = [];
      refSlots = [];
      effectSlots = [];
      pendingEffects = [];
      cleanupFns = [];
      formListeners = new Map();
      customValidity = "";
      focusedCount = 0;
      stateCursor = 0;
      refCursor = 0;
      effectCursor = 0;
    },
    render(props) {
      let tree = null;
      let guard = 0;
      do {
        dirty = false;
        stateCursor = 0;
        refCursor = 0;
        effectCursor = 0;
        pendingEffects = [];
        tree = mod.VnDateField(props);
        if (refSlots[0] && refSlots[0].current === null) {
          refSlots[0].current = mockInputEl;
        }
        const toRun = pendingEffects;
        pendingEffects = [];
        for (const item of toRun) {
          const prevCleanup = effectSlots[item.idx]?.cleanup;
          if (typeof prevCleanup === "function") prevCleanup();
          const cleanup = item.effect();
          effectSlots[item.idx] = { deps: item.deps, cleanup };
          if (typeof cleanup === "function") cleanupFns.push(cleanup);
        }
      } while (dirty && guard++ < 8);
      return extractElements(tree);
    },
    dispatchCaptureSubmit() {
      const listener = formListeners.get("submit:true");
      let defaultPrevented = false;
      let propagationStopped = false;
      let immediateStopped = false;
      if (listener) {
        listener({
          preventDefault() { defaultPrevented = true; },
          stopPropagation() { propagationStopped = true; },
          stopImmediatePropagation() { immediateStopped = true; },
        });
      }
      return {
        hasListener: Boolean(listener),
        defaultPrevented,
        propagationStopped,
        immediateStopped,
      };
    },
    getCustomValidity() {
      return customValidity;
    },
    getFocusedCount() {
      return focusedCount;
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

test("VnDateField renders strict dd/mm/yyyy text input with attributes inside span wrapper", () => {
  harness.resetSlots();
  const { wrapper, input, errorEl } = harness.render({
    id: "filter-from",
    name: "from_date",
    value: "2026-09-07",
    onChange: () => {},
    ariaLabel: "Từ ngày",
    className: "w-full field-class",
    "data-testid": "filter-from-input",
    required: true,
    title: "Chọn từ ngày",
  });
  assert.equal(wrapper.type, "span");
  assert.match(wrapper.props.className, /\bw-full\b/);
  assert.equal(input.type, "input");
  assert.equal(input.props.type, "text");
  assert.equal(input.props.inputMode, "numeric");
  assert.equal(input.props.placeholder, "dd/mm/yyyy");
  assert.equal(input.props.value, "07/09/2026");
  assert.equal(input.props.id, "filter-from");
  assert.equal(input.props.name, "from_date");
  assert.equal(input.props["aria-label"], "Từ ngày");
  assert.equal(input.props.className, "w-full field-class");
  assert.equal(input.props["data-testid"], "filter-from-input");
  assert.equal(input.props.required, true);
  assert.equal(input.props.title, "Chọn từ ngày");
  assert.equal(errorEl, null);

  harness.resetSlots();
  const emptyRendered = harness.render({
    value: "",
    onChange: () => {},
    "aria-label": "Đến ngày",
  });
  assert.equal(emptyRendered.input.props.value, "");
  assert.equal(emptyRendered.input.props["aria-label"], "Đến ngày");
  assert.equal(emptyRendered.errorEl, null);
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

test("decideVnDateCommit preserves invalid draft with clear Vietnamese error (never reverts silently)", () => {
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
    { kind: "invalid", error: "Vui lòng nhập ngày hợp lệ (dd/mm/yyyy).", display: "" },
  );
  assert.deepEqual(
    decideVnDateCommit({ draft: "31/02/2026", currentValue: "2026-12-01" }),
    { kind: "invalid", error: "Ngày không hợp lệ (định dạng dd/mm/yyyy).", display: "31/02/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({
      draft: "01/01/2026",
      currentValue: "2026-05-10",
      min: "2026-05-01",
      max: "2026-05-31",
    }),
    { kind: "invalid", error: "Ngày không được trước 01/05/2026.", display: "01/01/2026" },
  );
  assert.deepEqual(
    decideVnDateCommit({
      draft: "15/06/2026",
      currentValue: "2026-05-10",
      min: "2026-05-01",
      max: "2026-05-31",
    }),
    { kind: "invalid", error: "Ngày không được sau 31/05/2026.", display: "15/06/2026" },
  );
});

test("VnDateField preserves invalid draft 31/02/2026, renders inline error, and blocks Save/Enter submit until fixed", () => {
  harness.resetSlots();
  let currentIso = "2026-12-01";
  const committed = [];
  const validityLog = [];
  let props = {
    id: "vfin-start",
    "data-testid": "vfin-period-create-start",
    value: currentIso,
    required: true,
    onValidityChange: (valid) => validityLog.push(valid),
    onChange: (iso) => {
      committed.push(iso);
      currentIso = iso;
      props = { ...props, value: iso };
    },
  };

  // 1. Initial render displays 01/12/2026 cleanly
  let view = harness.render(props);
  assert.equal(view.input.props.value, "01/12/2026");
  assert.equal(view.errorEl, null);
  assert.equal(harness.getCustomValidity(), "");
  assert.deepEqual(validityLog, [true]);

  // 2. Typing complete invalid date 31/02/2026 keeps 31/02/2026, shows inline error immediately, sets invalid
  view.input.props.onChange({ currentTarget: { value: "31/02/2026" } });
  view = harness.render(props);
  assert.equal(view.input.props.value, "31/02/2026");
  assert.equal(view.input.props["aria-invalid"], "true");
  assert.ok(view.errorEl);
  assert.equal(view.errorEl.props.role, "alert");
  assert.equal(view.errorEl.props["data-testid"], "vfin-period-create-start-error");
  assert.match(view.errorEl.props.children, /Ngày không hợp lệ/);
  assert.notEqual(harness.getCustomValidity(), "");
  assert.deepEqual(committed, []);
  assert.deepEqual(validityLog, [true, false]);

  // 3. Blurring keeps 31/02/2026 (NEVER reverts to 01/12/2026!) and keeps error visible
  view.input.props.onBlur();
  view = harness.render(props);
  assert.equal(view.input.props.value, "31/02/2026");
  assert.ok(view.errorEl);
  assert.deepEqual(committed, []);

  // 4. Pressing Enter blocks submit (preventDefault + stopPropagation) and preserves 31/02/2026
  let enterPrevented = false;
  let enterStopped = false;
  view.input.props.onKeyDown({
    key: "Enter",
    preventDefault: () => { enterPrevented = true; },
    stopPropagation: () => { enterStopped = true; },
  });
  view = harness.render(props);
  assert.equal(enterPrevented, true);
  assert.equal(enterStopped, true);
  assert.equal(view.input.props.value, "31/02/2026");
  assert.ok(view.errorEl);

  // 5. Clicking Save on a <form noValidate> fires capture submit listener -> blocks propagation & focuses input
  const submitAttempt = harness.dispatchCaptureSubmit();
  assert.equal(submitAttempt.hasListener, true);
  assert.equal(submitAttempt.defaultPrevented, true);
  assert.equal(submitAttempt.propagationStopped, true);
  assert.equal(submitAttempt.immediateStopped, true);
  assert.equal(harness.getFocusedCount(), 1);
  view = harness.render(props);
  assert.equal(view.input.props.value, "31/02/2026");

  // 6. Fixing draft to valid unpadded 5/12/2026 clears error, commits 2026-12-05, and unblocks submit
  view.input.props.onChange({ currentTarget: { value: "5/12/2026" } });
  view = harness.render(props);
  assert.equal(view.errorEl, null);
  assert.equal(view.input.props["aria-invalid"], undefined);
  assert.equal(harness.getCustomValidity(), "");
  assert.deepEqual(committed, ["2026-12-05"]);
  assert.deepEqual(validityLog, [true, false, true]);

  view.input.props.onBlur();
  view = harness.render(props);
  assert.equal(view.input.props.value, "05/12/2026");

  const validSubmit = harness.dispatchCaptureSubmit();
  assert.equal(validSubmit.defaultPrevented, false);
  assert.equal(validSubmit.propagationStopped, false);
});

test("VnDateField enforces min/max bounds, required clearing, and Escape restore", () => {
  harness.resetSlots();
  let currentIso = "2026-05-10";
  const committed = [];
  let props = {
    value: currentIso,
    min: "2026-05-01",
    max: "2026-05-31",
    required: true,
    onChange: (iso) => {
      committed.push(iso);
      currentIso = iso;
      props = { ...props, value: iso };
    },
  };

  let view = harness.render(props);
  assert.equal(view.input.props.value, "10/05/2026");

  // Out-of-bounds complete date stays as typed, renders bound error, and blocks form submit
  view.input.props.onChange({ currentTarget: { value: "01/01/2027" } });
  view = harness.render(props);
  assert.equal(view.input.props.value, "01/01/2027");
  assert.ok(view.errorEl);
  assert.match(view.errorEl.props.children, /31\/05\/2026/);
  assert.deepEqual(committed, []);
  assert.equal(harness.dispatchCaptureSubmit().defaultPrevented, true);

  // Escape explicitly restores last valid display and clears error
  view.input.props.onKeyDown({ key: "Escape", preventDefault: () => {} });
  view = harness.render(props);
  assert.equal(view.input.props.value, "10/05/2026");
  assert.equal(view.errorEl, null);
  assert.equal(harness.dispatchCaptureSubmit().defaultPrevented, false);

  // Partial typing (incomplete) shows error on blur/submit and preserves typed text
  view.input.props.onChange({ currentTarget: { value: "31/02" } });
  view = harness.render(props);
  assert.equal(view.errorEl, null);
  const blockedPartial = harness.dispatchCaptureSubmit();
  assert.equal(blockedPartial.defaultPrevented, true);
  view = harness.render(props);
  assert.equal(view.input.props.value, "31/02");
  assert.ok(view.errorEl);

  // Required empty keeps "", shows required error, and blocks submit
  view.input.props.onChange({ currentTarget: { value: "" } });
  view = harness.render(props);
  assert.equal(view.input.props.value, "");
  view.input.props.onBlur();
  view = harness.render(props);
  assert.equal(view.input.props.value, "");
  assert.ok(view.errorEl);
  assert.match(view.errorEl.props.children, /Vui lòng nhập ngày hợp lệ/);
  assert.equal(harness.dispatchCaptureSubmit().defaultPrevented, true);
  assert.deepEqual(committed, []);

  // Optional clear commits "" without error on blur/change
  props = { ...props, required: false };
  view = harness.render(props);
  view.input.props.onBlur();
  view = harness.render(props);
  assert.equal(view.errorEl, null);
  assert.deepEqual(committed, [""]);
  assert.equal(harness.dispatchCaptureSubmit().defaultPrevented, false);
});

test("VnDateField optional calendar button opens Vietnamese popover, supports same-day min/max, and resetSeq clears invalid draft", () => {
  harness.resetSlots();
  let currentIso = "";
  const committed = [];
  let props = {
    id: "worker-from",
    "data-testid": "worker-filter-date-from",
    value: currentIso,
    className: "min-h-11 sm:min-h-10 w-full rounded-lg border px-3",
    showCalendarButton: true,
    resetSeq: 0,
    max: "2026-10-15",
    onChange: (iso) => {
      committed.push(iso);
      currentIso = iso;
      props = { ...props, value: iso };
    },
  };

  let view = harness.render(props);
  assert.match(view.input.props.className, /\bpr-11 sm:pr-10\b/);
  const calBtn = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-btn",
  );
  assert.ok(calBtn);
  assert.equal(calBtn.props.type, "button");
  assert.equal(calBtn.props["aria-label"], "Chọn ngày từ lịch");
  assert.equal(calBtn.props["aria-expanded"], false);

  // Open calendar -> defaults to max's month (October 2026) when today > max
  calBtn.props.onClick();
  view = harness.render(props);
  const popover = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-popover",
  );
  assert.ok(popover);
  assert.equal(popover.props.role, "dialog");
  const titleEl = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-title",
  );
  assert.deepEqual(titleEl.props.children, ["Tháng ", 10, "/", 2026]);

  // Same-day boundary max="2026-10-15" MUST allow selecting 2026-10-15 while disabling 2026-10-16
  const sameDayBtn = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-day-2026-10-15",
  );
  const afterMaxBtn = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-day-2026-10-16",
  );
  assert.ok(sameDayBtn);
  assert.equal(sameDayBtn.props.disabled, false);
  assert.ok(afterMaxBtn);
  assert.equal(afterMaxBtn.props.disabled, true);

  // Prev/next month buttons shift month cleanly
  const prevBtn = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-prev",
  );
  prevBtn.props.onClick();
  view = harness.render(props);
  assert.deepEqual(
    view.allNodes.find((n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-title")
      .props.children,
    ["Tháng ", 9, "/", 2026],
  );
  const nextBtn = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-next",
  );
  nextBtn.props.onClick();
  view = harness.render(props);

  // Quick-jump month & year selects let users pick historical DOB years without paging
  const monthSelect = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-month",
  );
  const yearSelect = view.allNodes.find(
    (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-year",
  );
  assert.ok(monthSelect && yearSelect);
  yearSelect.props.onChange({ currentTarget: { value: "1998" } });
  monthSelect.props.onChange({ currentTarget: { value: "5" } });
  view = harness.render(props);
  assert.deepEqual(
    view.allNodes.find((n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-title")
      .props.children,
    ["Tháng ", 5, "/", 1998],
  );
  // Jump back to October 2026 before picking 2026-10-15
  view.allNodes
    .find((n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-year")
    .props.onChange({ currentTarget: { value: "2026" } });
  view.allNodes
    .find((n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-month")
    .props.onChange({ currentTarget: { value: "10" } });
  view = harness.render(props);

  // Select 2026-10-15 from calendar -> displays 15/10/2026, commits 2026-10-15, closes popover
  view.allNodes
    .find((n) => n.props?.["data-testid"] === "worker-filter-date-from-day-2026-10-15")
    .props.onClick();
  view = harness.render(props);
  assert.equal(view.input.props.value, "15/10/2026");
  assert.deepEqual(committed, ["2026-10-15"]);
  assert.equal(
    view.allNodes.find(
      (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-popover",
    ),
    undefined,
  );

  // Reopen calendar and use "Xóa ngày" -> clears to ""
  view.allNodes
    .find((n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-btn")
    .props.onClick();
  view = harness.render(props);
  view.allNodes
    .find((n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-clear")
    .props.onClick();
  view = harness.render(props);
  assert.equal(view.input.props.value, "");
  assert.deepEqual(committed, ["2026-10-15", ""]);

  // Typing invalid 31/02/2026 keeps draft & error while value remains "", then resetSeq bump clears draft
  view.input.props.onChange({ currentTarget: { value: "31/02/2026" } });
  view = harness.render(props);
  assert.equal(view.input.props.value, "31/02/2026");
  assert.ok(view.errorEl);
  assert.deepEqual(committed, ["2026-10-15", ""]);

  // Escape while calendar open closes only calendar without losing draft
  view.allNodes
    .find((n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-btn")
    .props.onClick();
  view = harness.render(props);
  assert.ok(
    view.allNodes.find(
      (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-popover",
    ),
  );
  view.input.props.onKeyDown({
    key: "Escape",
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  view = harness.render(props);
  assert.equal(
    view.allNodes.find(
      (n) => n.props?.["data-testid"] === "worker-filter-date-from-calendar-popover",
    ),
    undefined,
  );
  assert.equal(view.input.props.value, "31/02/2026");

  // External resetSeq bump (e.g. Xóa bộ lọc) wipes invalid draft even though value stayed ""
  props = { ...props, resetSeq: 1 };
  view = harness.render(props);
  assert.equal(view.input.props.value, "");
  assert.equal(view.errorEl, null);

  // Same-day min="2026-10-15" (Đến ngày when Từ ngày = 2026-10-15) allows picking 2026-10-15
  const cells = harness.buildVnCalendarMonthCells({
    year: 2026,
    month: 10,
    selectedIso: null,
    todayIso: "2026-12-08",
    min: "2026-10-15",
  });
  const day14 = cells.find((c) => c.kind === "day" && c.iso === "2026-10-14");
  const day15 = cells.find((c) => c.kind === "day" && c.iso === "2026-10-15");
  assert.equal(day14.disabled, true);
  assert.equal(day15.disabled, false);
});
