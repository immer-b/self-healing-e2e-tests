# How a test heals: a walkthrough of `results.robot`

This walks one suite, [`e2e/specs/results.robot`](../e2e/specs/results.robot), from a broken selector to a passing, healed test. All numbers, selectors and scores below come from a real `run_e2e.py` run. They are taken from `results/v<n>/self-healing.json` and `.healing-store/results/*.json`, and were checked against the current scoring code.

The page objects in [`ResultsPage.resource`](../e2e/resources/ResultsPage.resource) are written for **UI v1** only. The same tests then run against **v2** and **v3**, two redesigns of the Results page, and pass by healing.

| | v1 (what the tests were written for) | v2 | v3 |
| --- | --- | --- | --- |
| Records | `<table id="results-table">` | `div.grid-row[role=row]` grid | `<li class="result-card">` cards |
| Row actions | `⋯` dropdown menu | popover | drawer (`<aside>`) |
| Search box | `<input id="search">` + `<label>Search</label>` | no id, different label | no id, `data-qa="search-box"`, `aria-label` |
| Result count | `<p id="result-count">6 records</p>` | `<span>` in a header | `<div>Showing 6 records</div>` |

---

## 1. The failure

Take **`Filters By Free Text`** on v3:

```robotframework
Filters By Free Text
    Search Records    beta          # ← breaks here
    Result Count Should Be    1
    ...
```

```robotframework
Search Records
    [Arguments]    ${text}
    ${field}=    Heal Element    results    search    css:#search
    Input Text    ${field}    ${text}
```

The selector `css:#search` was right for v1:

```html
<!-- v1 -->
<label for="search">Search</label>
<input id="search" type="search" placeholder="Search records">
```

v3 dropped the id and the `<label>`:

```html
<!-- v3 -->
<div class="search-bar">
  <input type="search" data-qa="search-box" aria-label="Search records" placeholder="Search…">
  <select data-qa="status-select" aria-label="Filter by status">…</select>
</div>
```

> [!CAUTION]
> **Without self-healing**, `Input Text    css:#search    beta` fails with SeleniumLibrary's
> `Element with locator 'css:#search' not found.` That would fail every test in the suite that
> touches the search box, the filter, the counter, the rows, the menus or the form: 10 out of 10 tests
> in `results.robot` on v2 and on v3.

With `Heal Element`, the same lookup goes down this path instead:

```mermaid
flowchart TD
    A["Heal Element results search css:#search"] --> B{"primary selector<br/>matches within 1.5 s?"}
    B -- yes --> R["record / refresh baseline fingerprint<br/>(.healing-store/results/search.json)"] --> OK1["return element (no heal)"]
    B -- "no: v3 has no #search" --> C{"healed selector cached<br/>for this page URL this run?"}
    C -- "yes, and it still scores ≥ 0.45" --> OK2["return element<br/>log: … (score 0.871, cached)"]
    C -- no --> D["load baseline fingerprint<br/>results / search"]
    D -- missing --> F1["FAIL: no baseline fingerprint to heal from"]
    D --> E["fingerprint every visible element on the page<br/>score each against the baseline"]
    E --> P{"best candidate accepted?<br/>(see §4)"}
    P -- "no: keep rescanning for up to 3 s" --> E
    P -- "timed out" --> F2["FAIL: could not heal selector …<br/>Top candidates: …"]
    P -- yes --> H["cache healed selector<br/>log 'self-healed …'<br/>add heal event"] --> OK3["return element"]
```

On v3 the primary selector gets its 1.5 s and matches nothing, nothing is cached yet, so the healer scans the page.

---

## 2. The fingerprint: what was recorded on v1

Every time a primary selector **does** match (every v1 run), the healer runs [`fingerprint.js`](../self_healing/fingerprint.js) in the browser on the element it found and stores the result. The file is only rewritten when something changed. This is the v1 baseline for `results.search`, from `.healing-store/results/search.json`:

```json
{
  "pageId": "results",
  "elementKey": "search",
  "selector": "css:#search",
  "fingerprint": {
    "tag": "input",
    "role": "searchbox",
    "id": "search",
    "classes": [],
    "attributes": { "placeholder": "Search records", "type": "search" },
    "text": "",
    "accessibleName": "Search",
    "context": {
      "label": "Search",
      "parentText": "Search Status filter All statuses active inactive pending Add record",
      "ancestorLabels": []
    },
    "path": ["div", "main", "div", "body", "html"],
    "childCount": 0,
    "textLength": 0
  },
  "updatedAt": "2026-11-24T15:23:20.080Z"
}
```

| Field | Where it comes from | Why it survives a redesign |
| --- | --- | --- |
| `tag` | element tag name | inputs stay inputs, buttons stay buttons |
| `role` | `role` attribute or the implicit ARIA role (`input type=search` → `searchbox`) | the widget's purpose rarely changes |
| `id`, `classes`, `attributes` | id, class list, and `name type placeholder title aria-label href data-qa data-testid data-test for` | identifier words (`search`, `records`) often reappear in new ids/attributes |
| `text` | the element's visible text, max 120 chars | button and menu captions |
| `accessibleName` | `aria-labelledby` → `aria-label` → `<label>` → `placeholder` → `title` → `alt` (→ text for buttons, links, cells…) | what a screen reader announces, the most stable signal of all |
| `context.label` | the associated `<label>`, else the text of a neighbouring sibling | the caption next to a field |
| `context.parentText` | parent's text minus the element's own (only if the parent is short, ≤ 80 chars) | nearby words |
| `context.ancestorLabels` | `aria-label`s, `<caption>`s and `<legend>`s of up to 3 ancestors | "inside the *Edit record* dialog" |
| `path` | up to 6 ancestor tag names | rough position in the page |
| `childCount`, `textLength` | | overall shape |

The baseline is addressed as **page → element** (`results` → `search`). The page id and key are the first two arguments of `Heal Element`. The selector is not part of the address, so the baseline outlives the selector.

---

## 3. Scoring: how the v3 search box was found

On v3 the healer fingerprints every visible element on the page (capped at 3,000) and compares each one with the baseline, feature by feature. Each feature returns a similarity from 0 to 1. The score is the **weighted mean of the features that apply**.

### The weights

From `DEFAULT_WEIGHTS` in [`scoring.py`](../self_healing/scoring.py):

| Feature | Weight | | How it's compared |
| --- | ---: | --- | --- |
| `accessibleName` | **3** | `███████████████` | fuzzy text match |
| `tag` | 2 | `██████████` | 1 same tag · 0.5 same family (`input/textarea/select`, `button/a`, `tr/li/article/div/section` …) · 0 |
| `role` | 2 | `██████████` | same, with role families (`textbox/searchbox/combobox`, `button/link/menuitem/tab` …) |
| `type` | 2 | `██████████` | exact match of `type` |
| `text` | 2 | `██████████` | fuzzy text match |
| `attributes` | 1.5 | `███████▌` | word overlap (Jaccard) of id + classes + kept attributes |
| `context` | 1.5 | `███████▌` | fuzzy match of label / ancestor labels / parent text, best of three ways (below) |
| `path` | 0.5 | `██▌` | longest common subsequence of the ancestor tags |
| `structure` | 0.5 | `██▌` | ratio of child counts and of text lengths |

**A feature with nothing in the baseline is skipped, not scored 0.** The v1 search box has no text, so `text` drops out and the remaining weights sum to **13**. A candidate is never penalised for information the baseline never had.

*Fuzzy text match* (`text_similarity`): 1.0 for equal text after lower-casing and squashing whitespace, otherwise the best of whole-word containment, word overlap, "all words of the shorter text appear in the longer one", and character-bigram overlap. Non-identical text is capped at 0.95, so an exact match always wins a tie.

### The winning candidate: `[data-qa="search-box"]`

Fingerprint of the v3 `<input>`: `tag=input`, `role=searchbox`, `type=search`, `accessibleName="Search records"` (from `aria-label`), attribute words `search search records search box`, no label, and the neighbouring `<select>`'s options as context.

| Feature | Baseline (v1) | Candidate (v3) | Similarity | × weight | = points |
| --- | --- | --- | ---: | ---: | ---: |
| tag | `input` | `input` | 1.000 | 2 | 2.000 |
| role | `searchbox` | `searchbox` | 1.000 | 2 | 2.000 |
| type | `search` | `search` | 1.000 | 2 | 2.000 |
| accessibleName | `Search` | `Search records` | 0.800 | 3 | 2.400 |
| text | *(empty)* | | *skipped* | – | – |
| attributes | {search, records} | {search, records, box} | 0.667 | 1.5 | 1.000 |
| context | label `Search` · parent `Search Status filter All statuses …` | label/parent `All statuses active inactive pending` | 0.731 | 1.5 | 1.096 |
| path | div main div body html | div header div div body html | 0.667 | 0.5 | 0.333 |
| structure | 0 children, 0 chars | 0 children, 0 chars | 1.000 | 0.5 | 0.500 |
| | | | | **13** | **11.329** |

**Score = 11.329 / 13 = 0.871.** That clears the 0.6 threshold, so it's accepted.

How the less obvious numbers come out:

- **accessibleName 0.800.** Every word of `search` appears in `search records`, which scores 0.6 + 0.4 × (1 of 2 distinct words) = 0.8.
- **attributes 0.667.** 2 shared words out of 3 distinct (`search`, `records` vs. `search`, `records`, `box`).
- **context 0.731.** Context is scored three ways and the best wins: the direct label match (`Search` vs. the options text, 0.06), the slot-by-slot average (0.43), and a *cross-slot* match, where the baseline's parent text `…Status filter All statuses active inactive pending…` matches the candidate's label/parent text at 0.812, × 0.9 = **0.731**. v3 moved the "neighbouring words" into a different slot, and the cross-slot comparison still finds them.
- **path 0.667.** 4 of 6 ancestors line up in order (`div … div body html`).

The healed selector is built for the winner in this order of preference: a unique `id`, then a unique `data-qa`/`data-testid`/`data-test`, then a tag path from the nearest unique id. That's why v3 heals to the readable `[data-qa="search-box"]`, while v2, which has no such attribute, heals to `#root > div > header > input`.

### Two variants used by `ResultsPage.resource`

**`dynamic_text=${TRUE}`: the result counter.** The counter's text changes every test (`6 records`, `1 records`, `0 records`). Text is then compared by **format only**: `6 records` → `9 a`, `Showing 6 records` → `a 9 a`. Half of the text weight moves to context:

| | text | context |
| --- | ---: | ---: |
| normal | 2 | 1.5 |
| `dynamic_text` | **1** | **2.5** |

v2 `resultCount` → `#root > div > header > span`: tag 0.5 (`p`→`span`, same family) · role 1.0 (`status`) · text 1.0 (same format) · attributes 0.33 · path 0.6 · structure 1.0 = 5.3 / 7.5 = **0.707**. Context and accessibleName were empty in the baseline, so they were skipped.

**`Heal Elements` (collections): the record rows.** For a list, every item's text is data, so `text` and `context` are ignored and only *structure* is compared (`ignore_content`). v3 `rows` → `li.result-card`: tag 0.5 (`tr`→`li`) · role 0.5 (`row`→`listitem`) · path 0.5 · structure 0.86 = 2.68 / 5 = **0.536**. The healer then turns the single winner into a selector for all its siblings: `#root > div > ul > li.result-card`.

**`scope=${row}`: the `⋯` button.** `row.actions` is searched only inside the row that `Row` returned, so the other five rows' buttons can't compete. The healed selector is relative to that row (`:scope > div > button`).

---

## 4. When a heal is accepted

From `pick_best` in `scoring.py`, with the defaults of the `SelfHealing` library:

```mermaid
flowchart LR
    S["best score"] --> T{"≥ 0.60<br/>threshold"}
    T -- yes --> A["accept"]
    T -- no --> M{"≥ 0.45<br/>min_score"}
    M -- no --> X["reject → rescan, then fail"]
    M -- yes --> G{"leads the runner-up<br/>by ≥ 0.10?<br/>(min_margin)"}
    G -- yes --> A
    G -- no --> X
```

For collections, the runner-up has to come from a *different* group. Sibling rows score alike and don't count as competitors.

Every element `results.robot` healed, first (uncached) heal per run:

| Element key | v2 score | | v3 score | |
| --- | ---: | --- | ---: | --- |
| `form.status` | 0.929 | `███████████████████░` | 0.910 | `██████████████████░░` |
| `form.owner` | 0.918 | `██████████████████░░` | 0.910 | `██████████████████░░` |
| `form.name` | 0.887 | `██████████████████░░` | 0.910 | `██████████████████░░` |
| `row.menu.view` | 0.864 | `█████████████████░░░` | 0.769 | `███████████████░░░░░` |
| `row.menu.delete` | 0.863 | `█████████████████░░░` | 0.969 | `███████████████████░` |
| `row.menu.edit` | 0.861 | `█████████████████░░░` | 0.906 | `██████████████████░░` |
| `statusFilter` | 0.852 | `█████████████████░░░` | 0.783 | `████████████████░░░░` |
| `form.amount` | 0.827 | `█████████████████░░░` | 0.910 | `██████████████████░░` |
| `form.save` | 0.797 | `████████████████░░░░` | 0.912 | `██████████████████░░` |
| `rows` | 0.750 | `███████████████░░░░░` | 0.536 ⚠ | `███████████░░░░░░░░░` |
| `addRecord` | 0.731 | `███████████████░░░░░` | 0.668 | `█████████████░░░░░░░` |
| `resultCount` | 0.707 | `██████████████░░░░░░` | 0.580 ⚠ | `████████████░░░░░░░░` |
| `confirmDelete` | 0.701 | `██████████████░░░░░░` | 0.834 | `█████████████████░░░` |
| `search` | 0.617 | `████████████░░░░░░░░` | 0.871 | `█████████████████░░░` |
| `row.actions` | 0.581 ⚠ | `████████████░░░░░░░░` | 0.650 | `█████████████░░░░░░░` |
| `details` | 0.451 ⚠ | `█████████░░░░░░░░░░░` | 0.689 | `██████████████░░░░░░` |

⚠ means below the 0.6 threshold and accepted only on the margin rule. **`details` on v2 (0.451)** is the weakest heal in the suite: the v1 `#details-modal` dialog became an inline `<section>`, so tag and role only get family credit. It passes because nothing else on the page comes close. It's the first candidate for a real selector (§6).

When nothing is accepted within 3 s, the test fails with the top three candidates and their breakdowns:

```text
[self-healing] results.details: could not heal selector "css:#details-modal". No candidate reached the threshold 0.6. Top candidates:
  <score> <selector> {"tag": …, "role": …, …}
```

---

## 5. How to tell a test was healed

A healed test still **passes**. Healing never fails a test on its own. There are five places to see it:

**1. A log line per heal** in `log.html`, under the `Heal Element` keyword:

```text
self-healed results.search: "css:#search" -> "[data-qa="search-box"]" (score 0.871)
self-healed results.search: "css:#search" -> "[data-qa="search-box"]" (score 0.871, cached)
```

`cached` means the selector healed earlier in this run was reused (§6) instead of rescanning.

**2. The `self-healed` tag** on the test, added by the library's listener. In `report.html` → *Statistics by Tag*:

| Run | Results tests | tagged `self-healed` |
| --- | ---: | ---: |
| v1 baseline | 10 | 0 |
| v2 healed | 10 | 10 |
| v3 healed | 10 | 10 |

You can filter on it: `rebot --include self-healed results/output.xml`.

**3. The test teardown `Verify Healing`** in [`common.resource`](../e2e/resources/common.resource) turns those counts into assertions:
- on **v1** a test must not heal (`v1 selectors should never need healing`), so a heal there means a page-object selector is wrong;
- on **v2/v3** a test must heal (`v2 should be exercised through healed selectors`), so a pass can't come from a selector that just happened to still match.

**4. `self-healing.json`** next to `output.xml`. See §7.

**5. The baseline file isn't touched.** `.healing-store/results/search.json` keeps its v1 fingerprint and `updatedAt` after a v2/v3 run (see §6).

---

## 6. Keeping tests healed

### What is remembered, and for how long

```mermaid
sequenceDiagram
    participant T as results.robot
    participant H as Healer (memory, one run)
    participant S as .healing-store/results/
    Note over T,S: Run on v1
    T->>H: Heal Element results search css:#search
    H->>S: #search matched → write search.json (v1 fingerprint)
    Note over T,S: Run on v3 (new robot process)
    T->>H: Filters By Free Text: css:#search
    H->>S: no match → read search.json
    H->>H: scan + score → [data-qa="search-box"] 0.871, cache it
    T->>H: Reports Zero Results…: css:#search
    H->>H: known broken → skip the 1.5 s wait,<br/>re-check cached selector (still ≥ 0.45) → reuse
    Note over H: process ends → cache is gone
    Note over T,S: Next run on v3
    T->>H: css:#search
    H->>S: heals again from the same v1 fingerprint
```

| What | Where | Lifetime | Written when |
| --- | --- | --- | --- |
| **Baseline fingerprint** | `.healing-store/<page>/<key>.json` | permanent | the primary selector matches (and the fingerprint changed) |
| **Healed selector** | the healer's memory | one `robot` run | a heal is accepted. Keyed by page, key, selector and URL path + query |
| **Heal events** | `self-healing.json`, log, tag | per run, output only | every heal, including cached reuses |

So **every v2/v3 run heals again from the v1 fingerprint**. The healed selector isn't saved between runs. That's deliberate: each run checks the new UI against the last known-good one, instead of against whatever the previous heal guessed.

### Do we need to update the fingerprint?

**No.** For this suite the v1 fingerprint is the reference, and v2/v3 are meant to heal from it. Don't edit the store by hand. What you do depends on the situation:

| Situation | What to do |
| --- | --- |
| The UI change is temporary or still in flux (like v2/v3 here) | Nothing. Tests keep healing every run. Watch scores in `self-healing.json`. |
| The redesign is permanent | **Fix the selector in the page object** (step by step in [§8](#8-fixing-selectors-after-a-permanent-redesign)). On the next run the primary selector matches, and the healer **re-records the baseline from the new UI automatically**. |
| A low-margin heal (`details` 0.451, `rows` 0.536) | Same as above: give it a real selector before a further change pushes it under 0.45. |
| A fresh machine or CI job | The store is git-ignored (`.healing-store/`), so there's no baseline yet. Run **v1 first**: `run_e2e.py` does when v1 is selected (the default), but `--versions 2 3` on its own does not. Otherwise v2/v3 fail with `…matched nothing and there is no baseline fingerprint to heal from. Run the test once against a known-good UI to record one.` |
| A baseline recorded against the wrong element | Delete that one file (e.g. `.healing-store/results/details.json`) and run once on a known-good UI. |

There is a library switch, `update_baseline_on_heal=True`, that overwrites the baseline with each healed element's fingerprint ("learn the new UI"). It's **off** here, for two reasons. A wrong heal would become the new truth. And a series of small redesigns could drift the baseline away from the element the test was written for, one heal at a time, without any single heal looking suspicious.

---

## 7. What `self-healing.json` is for

The listener writes it when the run closes, to `results/v<n>/self-healing.json`, and only when at least one heal happened. It has one entry per heal event across all suites. The v3 run had 52 entries for the `results` page alone, because cached reuses are listed too. An entry looks like this:

```json
{
  "test": "v3 healed.Results.Filters By Free Text",
  "pageId": "results",
  "elementKey": "search",
  "originalSelector": "css:#search",
  "healedSelector": "[data-qa=\"search-box\"]",
  "score": 0.871,
  "breakdown": {
    "tag": 1.0, "role": 1.0, "type": 1.0, "accessibleName": 0.8,
    "attributes": 0.6666666666666666, "context": 0.7305882352941176,
    "path": 0.6666666666666666, "structure": 1.0
  },
  "url": "http://localhost:54811/query/",
  "fromCache": false
}
```

**The framework never reads it back.** It's a report for people and tools. Use it to:

- **review heals.** Sort by `score` to find the shaky ones. The table in §4 was built straight from this file.
- **see why a heal won.** `breakdown` shows which features carried the match (here: tag/role/type and the accessible name).
- **fix page objects.** `originalSelector` → `healedSelector` is the to-do list when a redesign becomes permanent.
- **track trends in CI.** Archive it per build. A score that goes down from build to build is an early warning, before the heal fails outright.
- **compare frameworks.** It uses the same camelCase format as the Playwright framework's `self-healing.json` attachment.

To list the distinct heals of a run:

```bash
python -c "import json; [print(f\"{e['score']:.3f}  {e['pageId']}.{e['elementKey']:16} {e['healedSelector']}\") for e in {(e['pageId'], e['elementKey']): e for e in json.load(open('results/v3/self-healing.json')) if not e['fromCache']}.values()]"
```

---

## 8. Fixing selectors after a permanent redesign

Healing is a **bridge, not a destination**. It keeps the suite green while the UI changes under it. Once the new UI is here to stay, "fixing the selector" means rewriting the selector in the page object so it matches the new UI **directly**, without healing. Then the healer is back to doing nothing on every run, until the next change.

> [!IMPORTANT]
> **Don't do this for v2/v3 in this repository.** All three layouts are kept on purpose, to demonstrate healing. If you switch `ResultsPage.resource` to v3 selectors, v1 starts healing and v3 stops, so `Verify Healing` fails both. The baselines would also flip between v1 and v3 fingerprints on every run. The steps below are for a real project, where the old UI goes away.

### Step by step

**1. Collect what healed.** Take the heals from the last run on the new UI, one per element, with old and new selector side by side:

```bash
python -c "import json; [print(f\"{e['score']:.3f}  {e['pageId']}.{e['elementKey']:16} {e['originalSelector']}  ->  {e['healedSelector']}\") for e in {(e['pageId'], e['elementKey']): e for e in json.load(open('results/v3/self-healing.json')) if not e['fromCache']}.values()]"
```

**2. Check that each heal picked the right element.** The heal passing the test isn't proof. Open the page, find the healed element, and confirm it's the one the test meant. Look hardest at anything below 0.6 (`rows` and `resultCount` on v3).

**3. Write a selector that is stable, not just one that works.** `healedSelector` is a *hint*. The healer builds it mechanically: a unique id, else a unique `data-qa`/`data-testid`/`data-test`, else a tag path. Tag paths like `#root > div > aside > nav > button:nth-of-type(1)` break on the next layout tweak. Choose in this order:

| Prefer | Example | Why |
| --- | --- | --- |
| 1. Test ids | `css:[data-qa="search-box"]` | They exist for tests and nothing else depends on them. |
| 2. Unique ids | `css:#search` | Stable, but sometimes generated or reused for styling/JS. |
| 3. Accessible attributes | `css:button[aria-label="More actions"]`, `css:aside[role="dialog"]` | What users and screen readers rely on, so it changes less often. |
| 4. Visible text | `xpath://nav//button[normalize-space()='Edit']` | Readable, but breaks on rewording or translation. |
| 5. Structure | `css:li.result-card` | Last resort. Keep it short and anchored to a meaningful class. |

When a key element has none of 1–3, ask the developers for a `data-qa` attribute. That's cheaper than any amount of healing.

For the v3 Results page this gives:

| Key | v1 selector (broken) | `healedSelector` (hint) | Selector to write |
| --- | --- | --- | --- |
| `search` | `css:#search` | `[data-qa="search-box"]` | `css:[data-qa="search-box"]`. The hint is already good: keep it. |
| `statusFilter` | `css:#status-filter` | `[data-qa="status-select"]` | `css:[data-qa="status-select"]` |
| `resultCount` | `css:#result-count` | `#root > div > header > div:nth-of-type(2)` | `css:.cards-header [role="status"]` |
| `rows` | `css:#results-table tbody tr[data-id]` | `#root > div > ul > li.result-card` | `css:li.result-card[data-record]` |
| `row.actions` | `css:button.row-menu` | `:scope > div > button` | `css:button[aria-label="More actions"]` |
| `row.menu.view` | `xpath:…//button[normalize-space()='View']` | `#root > div > aside > nav > button:nth-of-type(1)` | `css:nav.drawer-actions button[aria-label="View details"]` |
| `details` | `css:#details-modal` | `#root > div > aside` | `css:aside[role="dialog"][aria-label="Record details"]` (the same drawer is labelled "New record" when creating) |
| `form.save` | `css:#save-record` | `[data-qa="save-record"]` | `css:[data-qa="save-record"]` |

**4. Change only the selector.** Keep the page id and the key, so the existing baseline file is the one that gets updated and no orphaned file is left behind:

```diff
 Search Records
     [Arguments]    ${text}
-    ${field}=    Heal Element    results    search    css:#search
+    ${field}=    Heal Element    results    search    css:[data-qa="search-box"]
     Input Text    ${field}    ${text}
```

Keep the `Heal Element` call. The selector is new, but the protection against the *next* redesign stays.

**5. Run once against the new UI.** The primary selector now matches, so the healer fingerprints the new element. Because that fingerprint differs from the v1 one, it **rewrites `.healing-store/results/search.json`**. You don't touch the store yourself.

**6. Check the fix took.** For each fixed element:

- no `self-healed results.<key>` line in `log.html`;
- no entry for it in `self-healing.json` (the file isn't written at all when nothing healed);
- the test is no longer tagged `self-healed`, once all of its elements are fixed;
- `updatedAt` in its baseline file is from this run.

Then commit the page-object change. The store is local, so CI records the new baseline on its first run.

```mermaid
flowchart LR
    A["UI redesigned"] --> B["tests heal<br/>(scores in self-healing.json)"]
    B --> C{"permanent?"}
    C -- "not yet" --> B
    C -- yes --> D["check each heal,<br/>write a stable selector,<br/>same page id + key"]
    D --> E["run on new UI:<br/>primary matches →<br/>baseline re-recorded"]
    E --> F["no heals, no tag:<br/>ready for the next change"]
```

---

## 9. Limitations: when healing won't heal, or heals wrong

Healing can go wrong in three ways. It can **fail** (the test fails, which is at least visible), **heal the wrong element** (the test may still pass, the real danger), or **heal correctly while the test still fails**. [§10](#10-v4-the-limitations-live) runs most of these against a real page.

### It won't heal: the test fails

| Cause | Why | Example |
| --- | --- | --- |
| **No baseline** | Healing compares candidates with a fingerprint saved from a run where the selector worked. Without one there is nothing to compare. | A fresh clone or CI job running `--versions 2 3` without v1 (the store is git-ignored). A new element whose selector never matched. A renamed page id or key in `Heal Element`. |
| **Too much changed at once** | The score mixes tag, role, accessible name, text, attributes and context. Change most of them together and the best candidate drops below 0.45. | A button reworded *and* rebuilt as a `<div onclick>` with no role. A field whose label, placeholder and aria-label were all rewritten, e.g. by translation. |
| **Look-alikes** | Between 0.45 and 0.6 the winner must lead the runner-up by 0.1. Similar elements cancel each other out. | Several unlabeled inputs in one form. "Save" next to "Save draft". |
| **Not visible** | Only visible elements are candidates (`getClientRects`, `display`, `visibility`). | Menu items before the menu is open. Content in a collapsed panel or another tab. |
| **Shadow DOM or iframes** | The scan (`querySelectorAll('*')`) doesn't enter shadow roots or frames. | Web components, embedded widgets, payment iframes. |
| **Very large pages** | The scan stops at 3,000 visible elements, in document order. | A long grid where the target comes later. |
| **Slow rendering** | The primary selector gets 1.5 s, then the healer rescans for 3 s. | An element that waits on a slow API call. |
| **Collections with little to go on** | `Heal Elements` ignores text and context, so only tag, role, path and structure count. | v3 `rows` scored 0.536. One more layout change could put it under 0.45. |

### It heals the wrong element: the test may pass

- **Confident wrong picks.** At 0.6 or above, there's no margin check against the runner-up. A similar but wrong element is accepted without any warning, for example the Edit button of another row, or a different counter.
- **A broad selector still matches something.** If an old selector such as `css:button.row-menu` matches a *different* element after a redesign, no heal happens at all. Worse, the healer treats it as a normal match and **overwrites the baseline with the wrong element's fingerprint**, which spoils every later heal. Bare tags and shared class names carry the most risk.
- **A wrong scope spreads.** `row.actions` is searched inside whatever row `Row` returned. A wrong row makes every lookup scoped to it wrong too.
- **No competition.** `details` on v2 passed at 0.451 because nothing else came close. A weak match that wins only because nothing competes is unchallenged, not confirmed.

`Verify Healing` only checks *that* v2/v3 healed and v1 didn't, not that the heal chose the right element. The test's own assertions (`Row Should Contain`, `Result Count Should Be`) are what catch a wrong pick, so keep them on what the user actually sees.

### It heals correctly, but the test still fails

- **The interaction changed.** Healing finds an element. It doesn't change *how* the test uses it. A `<select>` rebuilt as a custom dropdown can be found, but `Select From List By Value` fails on it. A new step in the flow (an extra confirmation, a moved page, a hover-only menu) can't be healed either.
- **Only `Heal Element` / `Heal Elements` heal.** A bare SeleniumLibrary locator (`Click Element    css:#foo`) gets no healing.
- **Assertions aren't healed.** `Row Should Contain    Omega Pilot    $99` fails if the amount format changes, even though every element was found.

### Costs

- **Time.** A broken element costs 1.5 s of waiting plus a page scan, once per element and URL per run. The healed selector isn't kept between runs.
- **Brittle healed selectors.** Positional selectors are fine inside one run, because the cached selector is re-scored before reuse. They're bad candidates to copy into page objects (§8).
- **Per-machine baselines.** Each machine or CI job has its own `.healing-store` unless you point them at a shared store server.

### What reduces the risk

- Fix selectors when a change is permanent (§8). Don't let healing become the steady state.
- Review heals below 0.6 in `self-healing.json`. They were accepted only on the margin rule.
- Write specific primary selectors (test ids, ids, accessible attributes), never broad ones.
- Keep assertions on visible results, so a wrong heal fails loudly.
- Run v1 (or the last known-good UI) first on any fresh machine or CI job.

---

## 10. v4: the limitations, live

UI **v4** is a fourth layout of the Results page, [`LimitsLayout.tsx`](../../server-in-test/src/apps/query/layouts/LimitsLayout.tsx), built so the unchanged v1 page objects run into the limitations in §9. It is a working page for people. Its component tests ([`QueryApp.test.tsx`](../../server-in-test/tests/apps/QueryApp.test.tsx), `QueryApp v4 (limits)`) filter, create, edit, archive and delete through it. So every e2e failure below is a limit of healing, not a bug in the app. Login, Report and the hotel rounds pages show their v3 layout on v4.

```bash
python run_e2e.py --versions 1 4     # v1 records the baselines, then v4
```

v4 is **opt-in**: it isn't in the default run or in CI. It only runs `results.robot`, and its failures don't change the exit code. It also runs against a **copy** of the baselines, `results/v4/healing-store/`. One of the cases below overwrites a baseline with the wrong element, and that must not reach the v1–v3 runs.

### What happened

Real output of one run (`results/v4/output.xml` and `self-healing.json`):

| Test | Result | What v4 changed | Limitation (§9) |
| --- | --- | --- | --- |
| Lists Every Record With A Result Count | ✅ PASS | cards and a "*n* records shown" line, as in v3 | none: the control case |
| Filters By Free Text | ❌ FAIL `6 != 1` | a "Search help articles" box in the app bar; the real filter is "Find records" | confident wrong pick |
| Reports Zero Results When Nothing Matches | ❌ FAIL `6 != 0` | same | confident wrong pick |
| Filters By Status | ❌ FAIL `Select only works on <select> elements, not on button` | status filter is a custom button + listbox | interaction changed |
| Creates A Record | ❌ FAIL `could not heal selector "css:#record-name"` | the new-record form is inside a shadow root | shadow DOM |
| Reads A Record's Details | ❌ FAIL `could not heal selector "css:#details-modal"` | details split into two look-alike panels | look-alikes |
| Row Actions Work On Any Row: Delta Migration | ❌ FAIL (same) | same | look-alikes |
| Row Actions Work On Any Row: Zeta Rollout | ❌ FAIL (same) | same | look-alikes |
| Updates A Record | ❌ FAIL `None of 6 elements contains "Alpha Renamed"` | the old `#save-record` id is now on "Save draft" | old selector matches the wrong element |
| Deletes A Record After Confirmation | ⚠️ **PASS, wrongly** | "Confirm archive" button first, "Delete forever" link second | wrong heal, test passes |

**1 honest pass, 1 false pass, 8 failures.** Three of the failures (the search box twice, and the save button) come from the healer or the selector confidently picking the wrong element. Only the test's own assertions caught them.

```mermaid
flowchart LR
    subgraph ok["heal found the right element"]
      L["Lists Every Record ✅"]
      S["Filters By Status ❌<br/>interaction changed"]
    end
    subgraph wrong["wrong element, no warning"]
      F["Free Text / Zero Results ❌<br/>caught by count assertion"]
      U["Updates ❌<br/>caught by row assertion"]
      D["Deletes ⚠️ PASS<br/>nothing caught it"]
    end
    subgraph none["no heal"]
      C["Creates ❌<br/>shadow DOM"]
      V["Details ×3 ❌<br/>ambiguous"]
    end
```

### Case by case

#### Confident wrong pick: the help search box

```html
<nav class="app-bar" aria-label="App">
  <strong>Records</strong>
  <input type="search" class="help-search" aria-label="Search help articles" placeholder="Search help">
</nav>
<div class="filter-panel">
  <label class="find"><span>Find</span>
    <input type="search" name="q" aria-label="Find records" placeholder="Type to filter"></label>
  …
```

`search` healed to the **help box** with a score of **0.745**: tag, role and type all 1.0, and `"Search help articles"` contains the baseline's name `"Search"` (accessibleName 0.73). The real filter, "Find records", shares no word with "Search", so it lost. At 0.745 the threshold rule accepts the winner without looking at the runner-up. The log shows a normal heal:

```text
self-healed results.search: "css:#search" -> "#root > div > nav > input" (score 0.745)
```

The test typed `beta` into the help search, the list stayed at 6 records, and `Result Count Should Be    1` failed with `6 != 1`. Without that assertion the test would have passed.

#### Interaction changed: the custom status dropdown

```html
<button type="button" role="combobox" aria-label="Status filter" aria-haspopup="listbox">All statuses ▾</button>
<ul role="listbox"><li role="option">pending</li>…</ul>
```

`statusFilter` healed to **the right element** (0.65: role 1.0, accessibleName 1.0, attributes 1.0, tag 0.0 because `button` isn't in the `select` family). The next keyword, `Select From List By Value`, only works on a `<select>`:

```text
UnexpectedTagNameException: Message: Select only works on <select> elements, not on button
```

Healing can't fix this. The page object needs a new interaction: click the combobox, then click the option.

#### Shadow DOM: the new-record form

The "+ New record" button healed fine (`addRecord`, 0.734). The form it opens is rendered into an open shadow root on `<div class="quick-add-host">`. The healer's scan (`querySelectorAll('*')`) never sees the fields inside, so the best it can offer for `form.name` are the two search boxes outside:

```text
HealingError: [self-healing] results.form.name: could not heal selector "css:#record-name". No candidate reached the threshold 0.6. Top candidates:
  0.358 #root > div > nav > input {"tag": 1.0, "role": 0.5, "type": 0.0, "accessibleName": 0.0, "attributes": 0.0, "context": 0.6, "path": 0.5, "structure": 1.0}
  0.303 #root > div > div:nth-of-type(1) > label > input {"tag": 1.0, "role": 0.5, "type": 0.0, "accessibleName": 0.0, "attributes": 0.0, "context": 0.07, "path": 0.67, "structure": 1.0}
  0.122 #root > div > div:nth-of-type(1) > div > button {…}
```

The real "Name" field isn't in the list at all. This is the failure to expect whenever top candidates are all unrelated.

#### Look-alikes: two detail panels

```html
<div class="detail-panels">
  <section class="sheet-card" aria-label="Record summary"><h3>Beta Launch</h3><dl>Owner bob · Status inactive</dl>…</section>
  <section class="sheet-card" aria-label="Record history"><h3>Beta Launch</h3><dl>Amount $800 · Changed today</dl>…</section>
</div>
```

The v1 `details` baseline is one dialog called "Record details". Both panels score **almost the same**, because their names are equally close to "Record details" and their structure is identical:

```text
HealingError: [self-healing] results.details: could not heal selector "css:#details-modal". No candidate reached the threshold 0.6. Top candidates:
  0.488 #root > div > div:nth-of-type(2) > section:nth-of-type(2) {"tag": 0.5, "role": 0.5, "accessibleName": 0.42, "text": 0.78, …}
  0.481 #root > div > div:nth-of-type(2) > section:nth-of-type(1) {"tag": 0.5, "role": 0.5, "accessibleName": 0.42, "text": 0.71, …}
```

Both are above `min_score` (0.45), but 0.007 apart, well short of the 0.1 margin, so neither is accepted. **This is the margin rule doing its job.** Picking one would have been a coin flip, and the coin would have been wrong for "Reads A Record's Details": `bob` is in the *summary* panel, but the *history* panel scored higher.

#### Old selector matches the wrong element: "Save draft"

```html
<button id="save-record" type="button">Save draft</button>
<button type="submit" class="primary">Publish changes</button>
```

`css:#save-record` **still matches**, so no heal happens: no log line, no entry in `self-healing.json`. The test clicked "Save draft", which only keeps the changes in the view, and `Row Should Contain    Alpha Renamed` failed. The damage goes further. Because the primary selector matched, the healer **re-recorded the baseline** from the wrong button:

| `results/form.save` baseline | text | context.label | context.parentText |
| --- | --- | --- | --- |
| main store (`.healing-store`, from v1) | `Save` | `Cancel` | `Name Owner Status active inactive pending Amount Cancel` |
| v4 copy (`results/v4/healing-store`) | `Save draft` | `Publish changes` | `Publish changes Cancel` |

Any later heal of `form.save` from that store would look for something like "Save draft". That's why v4 runs on a copy. Run `diff` on the two `form%2Esave.json` files to see the change.

#### Wrong heal, test passes: "Confirm archive"

```html
<div class="confirm-sheet" role="dialog" aria-label="Delete record">
  <p>Delete Gamma Audit? Archiving hides it and can be undone.</p>
  <button type="button" class="primary">Confirm archive</button>
  <a href="#delete" role="button" class="danger-link">Delete forever</a>
  <button type="button">Keep</button>
</div>
```

`confirmDelete` healed to **"Confirm archive"** with **0.693**: a `<button>` with `type=button` like the baseline (tag, role, type 1.0), a name that shares "Confirm" with "Confirm delete" (0.48), and the same surroundings. "Delete forever" is an `<a>`, so it only gets family credit for its tag and nothing for type. Archiving hides the record in this view. The count dropped to 5 and no row contains "Gamma Audit", so **both assertions passed**. The record is still on the server.

```text
self-healed results.confirmDelete: "css:#confirm-delete" -> "#root > div > div:nth-of-type(2) > button:nth-of-type(1)" (score 0.693)
```

In the report this test looks exactly like a good healed test: PASS, tagged `self-healed`, one heal above the threshold. Only two things would catch it: an assertion that checks the outcome where it really happens (for example, that `GET /api/records` no longer returns Gamma Audit), or a person reading the healed selector.

### Not shown by v4

| Limitation | How to see it |
| --- | --- |
| No baseline | On a fresh clone, run `python run_e2e.py --versions 4` without v1. Every lookup fails with `…no baseline fingerprint to heal from…` |
| Slow rendering, > 3,000 elements, elements hidden until hover | Not built into v4. They fail with the same `could not heal` message as the shadow-DOM case. |

### What v4 teaches

- **A score says how similar the element is, not that it's the right one.** The help box (0.745) and "Confirm archive" (0.693) both scored higher than several correct heals in v2/v3.
- **Assertions are the real safety net.** They caught three wrong picks. The one wrong pick they missed was the one where the visible result matched but the real effect, the deletion, didn't happen.
- **Ambiguous failures are a feature.** The details failures are the healer refusing to guess.
- **A selector that still matches is unchecked.** Healing only kicks in when a selector *stops* matching. A reused id slips straight through and rewrites its own baseline.
