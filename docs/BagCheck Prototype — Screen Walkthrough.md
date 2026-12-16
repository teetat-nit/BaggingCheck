# BagCheck Prototype — Screen Walkthrough

Dec 3, 2026 · @Teetat

## Overview

The BagCheck MVP v1 prototype has three clickable boards, one per role. Together they show how floor work is split by Area, how photos attach to a Lot through a QR scan, and how every save becomes a new version. All UI copy is in Thai. Each board runs on its own sample data.

| Board          | Role                        | Frame               | What it covers                                                             |
| -------------- | --------------------------- | ------------------- | -------------------------------------------------------------------------- |
| 1 · Operator   | Operator on the line        | Phone, 390 × 844    | Pick Area, scan QR or type Lot No., take photos in the app, save a version |
| 2 · Supervisor | Supervisor (Area SB and BB) | Phone, 390 × 844    | Search by Lot No., view photos of any version, revision history            |
| 3 · Area admin | Area admin                  | Desktop, 1280 × 900 | Area master data, user roles per Area, audit log                           |

**Sample Areas used across the boards**

| Code | Thai name     | English name | Photos per Lot (min–max) | Reason required on change |
| ---- | ------------- | ------------ | ------------------------ | ------------------------- |
| SB   | ถุงเล็ก         | Small bag    | 2–10                     | No                        |
| BB   | ถุงใหญ่ (Jumbo) | Big bag      | 3–10                     | No                        |
| GR   | บด            | Grinding     | 2–8                      | No                        |
| RP   | รีแพ็ก          | Repack       | 1–8                      | Yes                       |

**Test script on the canvas**

1. Operator: pick Small bag → scan "new QR L-0003" → take 2 or more photos → save v1.
2. Scan "existing QR L-0001" → remove 1 photo, take 1 new photo → save v3.
3. Scan "L-0004 (Grinding)" → the app blocks it, because the Lot belongs to another Area.
4. Tap the Area chip → switch to Big bag and scan L-0001 again.
5. Supervisor: search L-0001, L-0002 and L-0004 (outside the supervisor's Areas).
6. Admin: edit rules, add an Area, try to delete an Area in use, view the audit log.

**Visual design**

The prototype and the app (`apps/web/src/styles.css`) take their visual style (not the screens) from the Figma Community file "Online Bike Shopping App": a dark, high-contrast theme. Restyled Dec 16, 2026.

| Element            | Style used                                                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Colours            | Navy page #242C3B; cyan #34C8E8 → indigo #4E4AF2 accent; text #FFFFFF / #D3D9E4 / #C3CAD8; links #7DD8F5                                                                                                              |
| Background         | Diagonal blue gradient band (#1670B3 → #4B4CED, 55% opacity) behind the lower part of each screen                                                                                                                     |
| Font               | Inter for Latin text, then IBM Plex Sans Thai (prototype) or Noto Sans Thai / Sarabun (app) for Thai                                                                                                                  |
| Top bar            | Dark navy bar: logo and title on the left, one account button on the right (avatar, name, role). It opens an account panel with role badges, a Thai / English switch, change password and sign out, each with an icon |
| Work-Area bar      | Operators only, under the top bar: pin icon, "Area ที่ทำงาน", the Area code and name; the whole bar is one large button to change Area                                                                                  |
| Buttons            | Primary: blue gradient with white text. Secondary: raised dark tile with a thin light edge. 14 px corners                                                                                                             |
| Area rows, cards   | Dark glass gradient (#353F54 → #222834), thin light edge, 20–22 px corners; the current Area has a cyan outline                                                                                                       |
| Inputs             | Recessed dark field (#1B2230), cyan focus ring                                                                                                                                                                        |
| Scanner and camera | Darkest navy (#10141C) so the camera image stands out; cyan scan frame                                                                                                                                                |
| Warnings, errors   | Blocked: dark amber panel with #FFD38A text. Errors: #FFB3B3. Saved: green #1E7A4C                                                                                                                                    |

Kept on purpose, for the shop floor: buttons are 56 px tall and the base font is 18 px in the app. Every text and background pair passes WCAG AA, including text over the gradient band (lowest is 4.9:1). The gradient start colour is darker than the Figma cyan because white text on the Figma colours is below 4.5:1.

## Operator board: scan, photograph, save

The operator works in one Area at a time: scan the Lot, take photos in the app, save. Each save creates a new version. The top bar shows the current Area as a chip (e.g. "SB Small bag · change") on every screen after the Area is picked.

&#91;embedded content: Operator flow · 7 screens, 1 Area check\]

A Lot that belongs to another Area stops at the orange block screen. Everything else loops scan → photos → save → scan next.

| Screen        | What it shows                                                                                                                                                                                                                                                                          | What the user can do                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Pick Area     | Only the Areas the user is assigned (sample: SB Small bag, BB Big bag), each with its minimum photos per Lot; a note to contact the Area admin if an Area is missing                                                                                                                   | Pick an Area (remembered for next time); open the Admin page                                                                                  |
| Home          | Title "Record Lot photos", the Area, and the hint "scan QR → attach photos → save, no LINE needed"; recent saves in this Area with version badges                                                                                                                                      | Scan QR; or type a Lot No. as a fallback and press Go; go to the Supervisor report                                                            |
| Scan QR       | Camera viewfinder with "point the camera at the QR"                                                                                                                                                                                                                                    | In the prototype, choose a simulated result: new Lot L-0003, existing Lot L-0001 (Small bag), or another Area's Lot L-0004 (Grinding); cancel |
| Blocked       | Orange warning: Lot X belongs to Area Y, but you are working in Area Z; one Lot can only be in one Area; ask the Area admin if the Area is wrong (audited)                                                                                                                             | Scan a new QR; go home                                                                                                                        |
| Lot record    | Lot No. card with source (scanned or typed) and Area badge. Banner: "New Lot, this save becomes v1 and binds the Lot to this Area" or "Saved v2 at 08:15 by Operator A; edits save as v3". Photo grid with "new" tags and × to remove; change summary (+n / −n photos); Area rule note | Add a photo, remove a photo, cancel, save                                                                                                     |
| In-app camera | Live view with an overlay stamp: Lot, Area, date-time, operator (company account)                                                                                                                                                                                                      | Shoot (adds a photo and returns), cancel                                                                                                      |
| Saved         | Green check, "Saved vN", Lot · Area · photo count, and "v(N−1) kept in revision history" when it was an update                                                                                                                                                                         | Scan the next QR; open in the Supervisor report                                                                                               |

## Supervisor board: Report by Lot

A supervisor finds a Lot's evidence by Lot No. only and can step back through every version. The header shows the role and its Areas ("Supervisor · Area: Small bag, Big bag") and a link back to the Operator view.

| Part             | What it shows                                                                                                                    | What the user can do                                                 |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Search card      | Lot No. field (default L-0001) and a Search button                                                                               | Type a Lot No. and search; input is trimmed and upper-cased          |
| Lot header       | Lot No., Area badge (e.g. "Area SB · Small bag"), current version badge, last edit time and person, total number of versions     | Read only                                                            |
| Photo grid       | Photos of the selected version, each labelled with its photo number and capture time; title says "current" or "previous version" | Read only                                                            |
| Revision history | One row per version, newest first: time, who, "created" or "+n / −n photos", total photos                                        | Tap a row to view that version's photos ("viewing" vs "view photos") |
| Footer note      | History cannot be deleted (append-only); every photo keeps Lot No., Area, time and photographer                                  | —                                                                    |

**Search outcomes in the sample data**

| Search          | Result                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| L-0001          | Found, Small bag, 3 versions (v1 Operator A, v2 Operator A, v3 Operator B)                                    |
| L-0002          | Found, Big bag, 1 version with 3 photos                                                                       |
| L-0004          | Blocked: orange notice "Lot L-0004 is outside the Areas you look after"; points to QA / CS, who see all Areas |
| Any other value | "Lot not found": check the number, or no photos have been saved yet                                           |

## Area admin board: master data, roles, audit

Area admins maintain Areas and who works in them without a new release. Changes reach the app the next time a user opens it. The page is the in-app Admin screen (React) and has three tabs.

**Tab 1 · Area**

- **Area list:** shows the count and a "+ Add Area" button. Columns: code, name (TH / EN), order, photos per Lot, reason required, status (active / retired), Lots using the Area, and an Edit button. Retired Areas show greyed out.
- **Edit form (side panel):** code, Thai name, English name, order, min photos, max photos, a "require a reason when photos change" checkbox and an "active" checkbox (untick to retire; old data stays searchable). Buttons: Save, Cancel, Delete.
- **Empty panel:** tells the user to pick Edit on a row or Add Area.

**Tab 2 · User roles by Area**

This tab is a grid with one row per user and one column per active Area. Each cell is a dropdown: no access, Operator or Supervisor. One person can hold roles in several Areas. QA / CS are not set here; a separate security role lets them see all Areas.

| User (sample) | SB         | BB         | GR       | RP  |
| ------------- | ---------- | ---------- | -------- | --- |
| Operator A    | Operator   | Operator   | —        | —   |
| Operator B    | —          | Operator   | —        | —   |
| Operator C    | —          | —          | Operator | —   |
| Supervisor K. | Supervisor | Supervisor | —        | —   |

**Tab 3 · Audit log**

The log lists master-data changes newest first, with time, who and what changed (field, old → new). Every Area save and every role change adds an entry. The footer notes that a master change counts as a 4M (Method) change: supervisors must be told before a new rule takes effect, and the audit cannot be deleted. Sample entries: "Imported starting Areas SB, BB, GR" and "Added Area RP · Repack (1–8 photos, reason required)".

## Rules and states shown in the design

The prototype already enforces the MVP's business rules in its behaviour, not only in its copy. These are the rules a build must keep.

| Rule                                                | Where it shows                                               | Behaviour in the prototype                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Lot No. is the only key                             | Operator record card, Supervisor search                      | Card says Lot No. is the only key for looking back; Report searches by Lot only                              |
| One Lot belongs to one Area                         | Operator "blocked" screen, Supervisor search                 | A Lot from another Area cannot be opened or photographed; supervisors see an out-of-scope notice             |
| A new Lot is tied to the current Area on first save | Operator "new Lot" banner                                    | The banner says this save becomes v1 and binds the Lot to the Area                                           |
| Every save is a new version; old versions are kept  | Operator "existing" banner, saved screen, Supervisor history | Saving gives v(n+1); v(n) moves to revision history; history is append-only                                  |
| Minimum photos per Area                             | Operator Save button                                         | The button reads "needs at least N photos" and is disabled below the Area minimum                            |
| No save without a change                            | Operator Save button and change summary                      | The button reads "no changes yet" until a photo is added or removed; the summary shows "+n / −n photos"      |
| In-app camera only                                  | Operator camera screen, rule note                            | Photos are stamped with Lot, Area, time and user; they are not saved to the phone gallery                    |
| Users see only their Areas                          | Operator Area picker, Supervisor scope                       | The Area list shows assigned Areas only (sample: SB, BB)                                                     |
| Area code format and uniqueness                     | Admin form                                                   | The code must be 2–4 English letters and unique; errors appear in a red box                                  |
| Names and photo limits are required                 | Admin form                                                   | Thai and English names are required; min photos ≥ 1 and ≤ max                                                |
| Code locked once used                               | Admin form                                                   | The code field is disabled and the hint says how many Lots use it (it is part of the photo path and history) |
| No delete once used                                 | Admin form                                                   | Delete is disabled with "turn off Active instead"; an unused Area can be deleted                             |
| Every master change is audited                      | Admin audit tab                                              | Each Area or role change adds a log entry with old → new values                                              |

**Other states:** an empty "recent saves" list ("no saves in this Area yet"), Lot not found in the Report, and a note on the Area picker to contact the Area admin if an Area is missing.

**Not in the prototype:** the reason-required rule is set on Areas (RP) but the Operator board has no reason field yet. Concurrent-save (409) handling, upload progress and errors, offline behaviour, zip download and the QA / CS all-Area view are not drawn either.
