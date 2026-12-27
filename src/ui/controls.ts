/**
 * The control rail.
 *
 * Native <input type="range"> and real <button>s, built from a list of specs.
 * The platform already gives us keyboard support, pointer capture, touch
 * behaviour and the right ARIA roles; a hand-rolled slider would be more code
 * and worse at all four.
 */

/** Shared by every control: when it does nothing, say so rather than lie. */
type Common = {
  /**
   * Whether this control does anything right now.
   *
   * A control that is live but has no effect is worse than one that is
   * plainly out of play — you turn it, nothing happens, and you stop
   * trusting the panel. Dimmed and labelled beats hidden: hiding it means
   * you never learn the capability exists.
   */
  enabled?: () => boolean;
  /**
   * Shown in place of the value while it is out of play. A few words.
   * A function where the reason itself depends on why it is out.
   */
  why?: string | (() => string);
};

export type Spec =
  | (Common & {
      kind: "slider";
      label: string;
      min: number;
      max: number;
      step: number;
      get: () => number;
      set: (v: number) => void;
      /** How the value reads. Numbers on a synth need units to mean anything. */
      format?: (v: number) => string;
    })
  | (Common & {
      kind: "segment";
      label: string;
      options: { value: string; label: string }[];
      get: () => string;
      set: (v: string) => void;
    });

export type Group = { label: string; controls: Spec[] };

export function buildRail(host: HTMLElement, groups: Group[], onChange: () => void) {
  host.textContent = "";
  const refresh: (() => void)[] = [];

  // Any change can take another control out of play — choosing a layout
  // decides which of the geometry controls mean anything — so the whole rail
  // re-reads itself after every move.
  const changed = () => {
    onChange();
    for (const f of refresh) f();
  };

  for (const g of groups) {
    const section = document.createElement("section");
    section.className = "group";

    const label = document.createElement("h2");
    label.className = "group-label";
    label.textContent = g.label;
    section.append(label);

    for (const spec of g.controls) {
      section.append(
        spec.kind === "slider" ? slider(spec, changed, refresh) : segment(spec, changed, refresh),
      );
    }
    host.append(section);
  }

  return { refresh: () => refresh.forEach((f) => f()) };
}

let uid = 0;

function slider(
  s: Extract<Spec, { kind: "slider" }>,
  onChange: () => void,
  refresh: (() => void)[],
): HTMLElement {
  const id = `c${uid++}`;
  const wrap = document.createElement("div");
  wrap.className = "control";

  const head = document.createElement("div");
  head.className = "control-head";

  const label = document.createElement("label");
  label.className = "control-label";
  label.textContent = s.label;
  label.htmlFor = id;

  const value = document.createElement("span");
  value.className = "control-value";

  head.append(label, value);

  const input = document.createElement("input");
  input.type = "range";
  input.id = id;
  input.min = String(s.min);
  input.max = String(s.max);
  input.step = String(s.step);

  const show = () => {
    const v = s.get();
    const live = s.enabled ? s.enabled() : true;
    input.value = String(v);
    input.disabled = !live;
    wrap.classList.toggle("out", !live);
    value.textContent = live
      ? s.format
        ? s.format(v)
        : trim(v, s.step)
      : reason(s.why);
  };
  show();
  refresh.push(show);

  input.addEventListener("input", () => {
    s.set(Number(input.value));
    value.textContent = s.format ? s.format(Number(input.value)) : trim(Number(input.value), s.step);
    onChange();
  });

  wrap.append(head, input);
  return wrap;
}

function segment(
  s: Extract<Spec, { kind: "segment" }>,
  onChange: () => void,
  refresh: (() => void)[],
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "control";

  const head = document.createElement("div");
  head.className = "control-head";
  const label = document.createElement("span");
  label.className = "control-label";
  label.textContent = s.label;

  const note = document.createElement("span");
  note.className = "control-value";

  head.append(label, note);

  const group = document.createElement("div");
  group.className = "segment";
  group.role = "group";
  group.ariaLabel = s.label;

  const buttons = s.options.map((o) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = o.label;
    b.addEventListener("click", () => {
      s.set(o.value);
      sync();
      onChange();
    });
    group.append(b);
    return b;
  });

  const sync = () => {
    const current = s.get();
    const live = s.enabled ? s.enabled() : true;
    wrap.classList.toggle("out", !live);
    buttons.forEach((b, i) => {
      b.setAttribute("aria-pressed", String(s.options[i].value === current));
      b.disabled = !live;
    });
    note.textContent = live ? "" : reason(s.why);
  };
  sync();
  refresh.push(sync);

  wrap.append(head, group);
  return wrap;
}

const reason = (why: string | (() => string) | undefined): string =>
  (typeof why === "function" ? why() : why) ?? "Not in play";

/** Show as many decimals as the step implies, and no more. */
function trim(v: number, step: number): string {
  const places = step >= 1 ? 0 : String(step).split(".")[1]?.length ?? 2;
  return v.toFixed(places);
}
