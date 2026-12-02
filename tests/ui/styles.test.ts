// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('styles switch from bottom to side navigation at 768px and enforce a 360px minimum', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  expect(css).toMatch(/min-width:\s*360px/);
  expect(css).toMatch(/@media \(min-width:\s*768px\)/);
});

it('uses the brand colour', () => {
  expect(readFileSync('src/ui/styles.css', 'utf8')).toMatch(/#2f5bea/i);
});

/** The declarations of the first rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\n|,\\s*)${esc}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[1];
}

const px = (body: string, prop: string): number => {
  const m = new RegExp(`(?:^|[;\\s])${prop}:\\s*(\\d+)px`).exec(body);
  return m ? Number(m[1]) : 0;
};

it('gives the to-do page 44px touch targets', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  // Every button on the page, and the rules that restyle particular ones, keep 44px.
  for (const sel of ['.todos-page button', '.tab', '.todos-page .agenda-title', '.todos-page .cal-mark', '.todos-page button.small']) {
    const body = ruleBody(css, sel);
    const h = px(body, 'min-height');
    // A rule that does not set min-height inherits the 44px of `.todos-page button`.
    if (sel === '.todos-page button.small' && h === 0) continue;
    expect(h, sel).toBeGreaterThanOrEqual(44);
  }
  // Checkboxes sit in a tappable box of at least 44 × 44; the visible box may be smaller.
  const hit = ruleBody(css, '.todos-page .hit');
  expect(px(hit, 'min-width')).toBeGreaterThanOrEqual(44);
  expect(px(hit, 'min-height')).toBeGreaterThanOrEqual(44);
  // No rule on the page brings a min-height under 44px.
  const page = css.slice(css.indexOf('/* To-do page'), css.indexOf('/* Export reminder'));
  for (const m of page.matchAll(/min-height:\s*(\d+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(44);
});

it('the weather line wraps instead of scrolling, and its credit link is a 44px tap target', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  const line = ruleBody(css, '.weather-line');
  expect(line).toMatch(/color:\s*var\(--muted\)/);
  expect(line).not.toMatch(/white-space:\s*nowrap/);
  expect(line).not.toMatch(/border|box-shadow/);
  const credit = ruleBody(css, '.weather-credit');
  expect(credit).toMatch(/display:\s*inline-block/);
  expect(px(credit, 'min-height')).toBeGreaterThanOrEqual(44);
});

it('long city names wrap in the weather settings instead of widening the card', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  const current = ruleBody(css, '.weather-settings .weather-current span');
  expect(current).toMatch(/overflow-wrap:\s*anywhere/);
  expect(current).toMatch(/min-width:\s*0/);
  const result = ruleBody(css, '.weather-settings .weather-results button');
  expect(result).toMatch(/overflow-wrap:\s*anywhere/);
});

it('the repeat settings wrap at 360px and every new control in the event editor is a 44px target', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  for (const sel of ['.weekday-buttons', '.repeat-interval', '.zone-notice']) expect(ruleBody(css, sel), sel).toMatch(/flex-wrap:\s*wrap/);
  for (const sel of ['.event-editor button', '.weekday-buttons button', '.scope-dialog button']) expect(px(ruleBody(css, sel), 'min-height'), sel).toBeGreaterThanOrEqual(44);
  expect(px(ruleBody(css, '.weekday-buttons button'), 'min-width')).toBeGreaterThanOrEqual(44);
  expect(px(ruleBody(css, ".event-editor input[type='number']"), 'min-height')).toBeGreaterThanOrEqual(44);
});

it('the update prompt sits above an open editor', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  const z = (sel: string) => Number(/z-index:\s*(\d+)/.exec(ruleBody(css, sel))?.[1]);
  expect(z('.update-prompt')).toBeGreaterThan(z('.modal-backdrop'));
  expect(z('.update-prompt')).toBeGreaterThan(z('.scope-backdrop'));
});

it('the 放弃 button is at least 44px tall', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  expect(px(ruleBody(css, '.failed-list button'), 'min-height')).toBeGreaterThanOrEqual(44);
});

it('each memo card colour class sets the background on the card, after .memo-card (same specificity)', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  for (const c of ['red', 'orange', 'yellow', 'green', 'blue', 'purple']) {
    expect(ruleBody(css, `.memo-card.note-${c}`), c).toContain(`var(--note-${c})`);
    expect(css.indexOf(`.memo-card.note-${c} {`)).toBeGreaterThan(css.indexOf('.memo-card {'));
  }
});

it('the copy toast is above the editors and below the update prompt', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  const z = (sel: string) => Number(/z-index:\s*(\d+)/.exec(ruleBody(css, sel))?.[1]);
  expect(z('.toast')).toBeGreaterThan(z('.modal-backdrop'));
  expect(z('.toast')).toBeGreaterThan(z('.scope-backdrop'));
  expect(z('.toast')).toBeLessThan(z('.update-prompt'));
});

it('the notes page keeps 44px touch targets, and a preview checkbox is itself a 44px tap target', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  for (const sel of ['.notes-page button', '.note-editor button', '.label-chips .chip', '.note-labels-input', '.note-editor-bar .note-title-input']) {
    expect(px(ruleBody(css, sel), 'min-height'), sel).toBeGreaterThanOrEqual(44);
  }
  const box = ruleBody(css, '.note-preview input[data-task]');
  expect(px(box, 'width')).toBeGreaterThanOrEqual(44);
  expect(px(box, 'height')).toBeGreaterThanOrEqual(44);
  const page = css.slice(css.indexOf('/* Notes page'));
  for (const m of page.matchAll(/min-height:\s*(\d+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(44);
});

it("hides the browser's own clear button in the search box (ours is ×)", () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  const body = ruleBody(css, '.searchbox-input::-webkit-search-cancel-button');
  expect(body).toMatch(/-webkit-appearance:\s*none/);
  expect(body).toMatch(/(?:^|[;\s])appearance:\s*none/);
});
