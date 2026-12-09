# Innovation 4th Edition — Pop-Up Rules & Design Guide

> This document defines the unified rules governing **when**, **for whom**, and **with what wording** informational and action pop-ups appear across all 115 cards (`B001`–`B115`) and turn actions. Use it as the single source of truth when implementing or auditing pop-ups.

---

## 1. Guiding Design Decisions (With Rationale)

The pop-up system rests on four core design choices:

### Decision 1 — One Unified Dogma Summary Format (Single Source Card + Details Box)
* **Rule:** All Dogma informational pop-ups across Player Turn (`CardActionNoticeModal`), Opponent Moves (`OpponentMoveModal`), and Pass & Play Recaps (`OpponentMoveModal` with `Recap`) share **one consistent layout**:
  * **Header & Card Tile:** Shows **only the single `<CardTile>` of the Dogma card that caused the effect** (`notice.cardDefId`, e.g. `WRITING`, `CLOTHING`, `THE PIRATE CODE`, `METALWORKING`). **Never** renders grids of stolen, tucked, melded, drawn, or scored outcome `<CardTile>`s.
  * **Details Box:** Below the card tile (inside the same dark scroll container used by `OpponentMoveModal` and `SelfExecuteModal`), displays the outcome text naming all cards the viewer is allowed to know — including cards drawn into your hand, drawn & scored, melded, tucked, stolen, or returned (e.g., `Clothing`, `Pottery`, `The Pirate Code`, `Writing`, `Metalworking`).
* **No `RepeatDrawModal`:** Repeat-draw loops (**Metalworking**, **Colonialism**, **Astronomy**, **Reclamation**, **Space Traffic**) no longer spawn separate per-card pop-ups on Player Turn or Opponent/Recap; they summarize cleanly in the exact same single Dogma card + text box modal (`CardActionNoticeModal` / `OpponentMoveModal`).
* **Why:**
  1. **No outcome-card image clutter:** Effects like **The Pirate Code** (stealing many score cards), **Clothing**, or mass-tucking cards previously flooded small screens with grids of card images. Showing only the triggering Dogma card keeps every pop-up compact and scannable.
  2. **Consistent across all modes:** Whether you play **Writing** (`WRITING` card + text naming the drawn card(s)), **Metalworking** (`METALWORKING` card + text summarizing each revealed/scored/kept card), or watch an opponent / Recap, the structure is identical.
  3. **Self-Execute remains distinct:** `SelfExecuteModal` *still* renders its own `<CardTile>` for the triggered card when `self-execute` fires (`!== 'off'` for Opponent/Recap, always on for Player Turn), and suppresses duplicate `CardActionNoticeModal` entries on the parent card for steps already reported inside `SelfExecuteModal`.

### Decision 2 — Show Pure Hand Draws on Player Turn
* **Rule:** Pure Dogma `"Draw [N]"` abilities into your hand (**Writing**, **The Wheel**, **Calendar**, **Fermenting** Ab1, **Railroad** Ab2, **Satellites** Ab2, **Stem Cells** Ab2, **Domestication** draw, **Pottery** Ab2, **Oars** Ab2, **Paper** Ab2, **Feudalism** Ab2, **Fission** Ab2, **Sharing Free Draw**, and post-prompt hand draws) display an informational pop-up on your turn when `playerTurnPopups` is active (`Vertical` in portrait/mobile, or `On` in any layout).
* **Exceptions & Aggregation:**
  * The **manual `Draw` turn action button** stays silent on Player Turn (you explicitly pressed Draw).
  * Multiple outcomes from one Dogma activation (e.g., **Pottery** Ab1 scoring `[2]` + Ab2 drawing `[1]`, or **Tools** returning 3 and melding `[3]`) are **aggregated into one `CardActionNoticeModal`** under the activating Dogma card (when they don't spawn `SelfExecuteModal`).
  * **Privacy when opponents share:** If an opponent shares a hand-draw card (e.g., **The Wheel**), your pop-up shows **your** drawn card names, while the opponent's line only reveals ages (e.g., `"Bob drew 2 [1] cards"`).
* **Why:** On mobile/vertical layouts (where your hand may be compacted or scrolled away) and whenever `autoEndTurn` immediately advances to the AI, silent Dogma draws left players guessing what they drew.

### Decision 3 — Card-Reveal & Outcome Pop-Ups Obey `playerTurnPopups` (`Choice 3A`)
* **Rule:** **Every informational-only Player Turn pop-up** (`CardActionNoticeModal`) — including repeat-draw summaries (**Metalworking**, **Colonialism**, **Astronomy**, **Reclamation**, **Space Traffic**), card-reveal notices (**Mysticism**, **Empiricism**, **Physics**, **Alchemy**, **Astrogeology**), unseen draw/meld/tuck/score outcomes (**Sailing**, **Optics**, **Robotics** miss, **Genetics**, **Steam Engine**, etc.), auto-resolved single-candidate effects, Demand/Share results, Sharing Free Draws, and failures — is governed uniformly by `playerTurnPopups` (`Off` / `Vertical` / `On`).
* **What stays outside `playerTurnPopups`:**
  * `DogmaPromptModal` (always shown when you have a decision to make).
  * `SelfExecuteModal` (always shown for structural Dogma/Chain Rule clarity).
  * `AchievementPopupModal` (governed by `achievementPopups`).
* **Why:** Matches the Settings contract (*"Informational-only popups during your turn (card action notices). Vertical shows them only in vertical layout."*), keeps desktop play fast by default, and still lets desktop players enable all informational pop-ups with one toggle (`On`).

### Decision 4 — Unmet Special Achievement Conditions & Win Checks Stay Silent
* **Rule:** **Translation** (`B033`, `World`) matches **Masonry** (`Monument`), **Construction** (`Empire`), **Invention** (`Wonder`), and **Astronomy** (`Universe`):
  * **Condition NOT met** → **No pop-up** (logged in Chronicle only).
  * **Condition IS met & available** → `AchievementPopupModal` (if `achievementPopups` is enabled).
  * **Condition IS met & unavailable** (junked or already claimed by another player) → `CardActionNoticeModal` (when `playerTurnPopups` is active).
  * **Unmet card win conditions** (**Empiricism**, **Collaboration**, **Globalization**, **Self Service**, **Bioengineering**, **A.I**, **Astrogeology**, **Solar Sailing**) → **Always silent** (no failure pop-up).
* **Why:** Special Achievements and win checks appear as secondary abilities on cards usually activated for Ability 1. Notifying every time you fail to hit 3 red cards, 5 splayed colors, or 20 lightbulbs creates noise; notifying when you *actually met* the requirement and were blocked by junking/stealing is genuinely useful.

### Decision 5 — No Outcome Image Grids; Always Name Viewer-Known Cards in Text
* **Rule:** `CardActionNoticeModal` **only** displays the triggering Dogma card's `<CardTile>` (matching `OpponentMoveModal`). Below that card, the dark details box states exact card names for everything visible to the viewer — cards drawn, tucked, melded, stolen (**The Pirate Code**, **Oars**), returned (**Pottery**, **Antibiotics**), or scored (**Clothing**, **Currency**, **Genetics**, auto-resolved scores) — while redacting hidden opponent cards to `[Age]` only for non-participants.
* **Why:** Showing outcome card images (such as every score card stolen by **The Pirate Code**, tucked stacks, or drawn hands) overwhelmed pop-ups cleanly; naming every outcome card in the compact text box under the causing Dogma card is clear, fast to read, and identical in structure across Player Turn, Opponent Moves, and Recaps.

---

## 2. Pop-Up Types & Settings Matrix

| Pop-Up Modal | Purpose | Controlled By | Applies To |
| :--- | :--- | :--- | :--- |
| **`DogmaPromptModal`** | Interactive choice (`choose_cards`, `choose_color`, `choose_yes_no`, `choose_value`, `choose_option`, `choose_order`). | Always shown when a human must choose (`>1` options or optional). | Active decision maker |
| **`OpponentMoveModal`** | Summarizes an opponent's turn action (`Draw`, `Meld`, `Achieve`, `Dogma`, or `... Recap`). | `showOpponentMoves` (AI) / `showHumanOpponentMoves` (Human Pass & Play). | Opponent / Recap |
| **`SelfExecuteModal`** | Shows triggered card (`CardTile`), non-demand/no-sharing badge, Chain Rule depth, and child outcomes. | Always on for Player Turn; respects `!== 'off'` for Opponent & Recap. | Turn / Opponent / Recap |
| **`CardActionNoticeModal`** | Shows the triggering Dogma card's single `<CardTile>` and a dark details box naming all viewer-known outcomes (draws, reveals, melds, tucks, steals, scores, returns, auto-actions, Demand/Share results, Free Draws) and failures. Never renders outcome card grids. | `playerTurnPopups` (`Off` / `Vertical` / `On`). | Player Turn |
| **`AchievementPopupModal`** | Celebrates Standard, Special, or Chain achievements (`Recap:` prefix in Pass & Play). | `achievementPopups` (`true` / `false`). Skipped on `gameover` for Standard/Chain (shown on `VictoryModal`); Special still pops up on `gameover`. | Turn / Opponent / Recap |

---

## 3. Rules by Context

### A. Live AI Opponent (`Opponent`)
Governed by `showOpponentMoves` (`off` | `dogma` | `full`) and `achievementPopups` (suppressed entirely in All-AI Auto Mode):

| Setting | Draw / Meld | Achieve | Dogma (non-self-execute, incl. Repeat-Draws) | Self-Execute (`B091`, `B092`, `B097` hit, `B101`, `B103`, `B108`, `B114`) |
| :--- | :--- | :--- | :--- | :--- |
| **`off`** | None | `AchievementPopupModal` only if `achievementPopups` is on | **None** (no `OpponentMoveModal`, **no** failure notice) — unless Human gets a `DogmaPromptModal` | **None** |
| **`dogma`** | None | `AchievementPopupModal` only if `achievementPopups` is on | **1 `OpponentMoveModal`** (`Dogma - <Card>`) showing the source card, icon participant boxes, and text summary (wait until AI prompts settle; split around Human prompt if AI acts further afterward) | `OpponentMoveModal` (excluding child sub-logs) + **`SelfExecuteModal`** in causal order |
| **`full`** | **`OpponentMoveModal`** (`<Actor> Drew Card` / `Meld - <Card>`) | `AchievementPopupModal` if on; else **`OpponentMoveModal`** (`<Actor> Achieved`) | Same as `dogma` | Same as `dogma` |

**What Opponent Pop-Ups Say (`OpponentMoveModal`):**
* **Header:** Actor name + title:
  * Dogma: `Dogma - <CARD NAME>` (with top-right `Action 1` / `Action 2` tag)
  * Meld (`full` only): `Meld - <CARD NAME>`
  * Draw (`full` only): `<Actor> Drew Card` (shows card backs `[Age]`, never hidden card names)
  * Achieve (`full` only, when `achievementPopups` off): `<Actor> Achieved`
* **Dogma body:** Card tile + per-player featured-icon comparison boxes (`Active`, `Share`, `Vuln`, `Ally`, `Safe`, `No share`) + public-safe outcome lines:
  * **Example (AI plays Metalworking `B002`):**
    * Title: `Dogma - METALWORKING`
    * Details: `"AI Bot: revealed & scored 2 card(s) with {{tower}} ([1], [1]); revealed WRITING [1] (no {{tower}}; kept in hand)"` (or full card names for revealed/scored cards when public).
  * **Example (AI plays Mysticism `B015`):**
    * Title: `Dogma - MYSTICISM`
    * Details (hit): `"AI Bot: Revealed & melded SAILING [1] (green matched board) and drew [1]."`
    * Details (miss): `"AI Bot: Revealed CLOTHING [1] (green not on board; kept in hand)."`
  * **Example (AI plays Computers `B092`):**
    * Popup 1 (`OpponentMoveModal`): `Dogma - COMPUTERS` → `"AI Bot: Splayed red up."`
    * Popup 2 (`SelfExecuteModal`): `ROBOTICS Self-Executes` (`AI Bot · Triggered by COMPUTERS`, badge `Non-demand effects only · No sharing`, subtitle `Via COMPUTERS: Drew & melded ROBOTICS [10].`, card tile `ROBOTICS`, details `"AI Bot: Scored top GREEN..."`).

---

### B. Multi-Human Pass & Play (`Recap`)
Governed by `showHumanOpponentMoves` (for human opponents) and `showOpponentMoves` (for AI opponents in mixed games), plus `achievementPopups`. Shown after clearing `PrivacyCurtain`:

1. **Exact Symmetry with Opponent Rules:**
   * `'off'` suppresses **all** opponent recap pop-ups — including `OpponentMoveModal` and `SelfExecuteModal` (only `AchievementPopupModal` if enabled, plus any pending `DogmaPromptModal` for the waking player).
   * `'dogma'` shows `Dogma Recap - <Card>` (`OpponentMoveModal`) and `Self-Execute Recap: <Card>` (`SelfExecuteModal`) in causal order. Repeat-draws stay inside `Dogma Recap`.
   * `'full'` adds `Meld Recap - <Card>`, `<Actor> Draw Recap`, and `<Actor> Achieve Recap` (when `achievementPopups` is off).
2. **Never Label Your Own Pre-Handoff Events as Recap:**
   * When Human A activates a card that triggers `SelfExecuteModal` or `AchievementPopupModal` *before* handing off a prompt to Human B, Human A sees those pop-ups live **before** `PrivacyCurtain` appears for Human B.
   * Only events executed by *other* players while Human A was behind the curtain are queued for Human A with `isRecap: true`.
3. **Live Mid-Dogma Prompt Handoff:**
   * When Human A activates Dogma and prompts Human B, after B clears `PrivacyCurtain` (if `showHumanOpponentMoves !== 'off'`), B sees `Dogma - <CARD>` (introducing the live Dogma they are about to respond to, plus any prior actors' public results) immediately before `DogmaPromptModal` (plus any earlier missed turns marked `Recap`).

**What Recap Pop-Ups Say:**
* **`OpponentMoveModal` (`isRecap: true`):**
  * `Dogma Recap - <CARD NAME>`
  * `Meld Recap - <CARD NAME>`
  * `<Actor> Draw Recap`
  * `<Actor> Achieve Recap`
* **`SelfExecuteModal` (`isRecap: true`):**
  * Header: `<Actor> · Triggered by <SOURCE CARD>`
  * Title: `Self-Execute Recap: <TARGET CARD>`
  * Subtitle: `Via <SOURCE CARD>: <trigger summary>` + `Non-demand effects only · No sharing` (+ `Chain Rule · Depth N` if nested)
* **`AchievementPopupModal` (`isRecap: true`):**
  * Title: `Recap: Standard Achievement · Age N` / `Recap: Special Achievement: <Name>` / `Recap: Chain Achievement · Age 11`
* **Secrecy rule in Recap wording:**
  * Public zones (board melds, tucks, reveals) name cards (`"Alice: Drew & melded SAILING [1]."`).
  * Private zones (opponent hand draws, hand returns, score pile draws/returns/transfers between other players) show **ages only** (`"Alice: Drew [2]."` / `"Alice: Returned [3] and scored [4]."`), except to the specific sender/recipient via `viewerMessages`.

---

### C. Player Turn (`Player Turn`)
Governed by `playerTurnPopups` (`off` | `vertical` | `on`), with `SelfExecuteModal` always on and `AchievementPopupModal` governed by `achievementPopups`:

#### C.1 Always Silent on Player Turn (No Informational Pop-Up)
1. **Manual basic turn actions:** Clicking `Draw`, `Meld`, or `Setup Meld` (`Achieve` uses `AchievementPopupModal` if enabled).
2. **Pure interactive choices with no hidden outcome:** When you pick every detail in `DogmaPromptModal` and nothing unseen happens afterward (e.g., choosing a color to splay on **Philosophy** Ab1, picking cards to meld on **Masonry** Ab1, declining an optional prompt with `Skip` / `Decline` / `Choose None`).
3. **Unmet Special Achievement conditions** (**Masonry**, **Construction**, **Translation**, **Invention**, **Astronomy** when board requirement is not satisfied).
4. **Unmet Card Win Conditions** (**Empiricism**, **Collaboration**, **Globalization**, **Self Service**, **Bioengineering**, **A.I**, **Astrogeology**, **Solar Sailing**).
5. **Demand-conditional Ability 2 skips** when Ability 1 transferred/returned 0 cards (**Oars** Ab2, **Mapmaking** Ab2, **Gunpowder** Ab2, **Pirate Code** Ab2, **Vaccination** Ab2) — because Ability 1 already reported the Demand failure/result.

#### C.2 Always Shown on Player Turn (Even If `playerTurnPopups` = `off` / Desktop `vertical`)
1. **`DogmaPromptModal`**: Any interactive decision.
2. **`SelfExecuteModal`**: Any self-execution (**Satellites** Ab3, **Computers** Ab2, **Robotics** Ab2 hit, **Self Service** Ab2, **Software** Ab2, **Near-Field Comm** Ab2, **Escapism**), including demand-only cards (`No non-demand abilities to execute`) and Chain Rule nesting.
3. **`AchievementPopupModal`**: When `achievementPopups` is on.

#### C.3 Shown When `playerTurnPopups` Is Active (`Vertical` in Portrait, or `On` Anywhere)
Every Player Turn informational pop-up uses **`CardActionNoticeModal`**: it displays the single `<CardTile>` of the Dogma card (`sourceCardDefId`), icon/summary layout consistency, and a details box below listing exact viewer-known card names:

1. **Repeat-Draw Loops (`Metalworking`, `Colonialism`, `Astronomy`, `Reclamation`, `Space Traffic`)**:
   * **What it shows:** The single triggering card (`METALWORKING`, `COLONIALISM`, etc.) + a concise details box summarizing every card revealed, scored, tucked, or melded across the loop.
2. **Card-Reveal & Unseen Outcomes**:
   * **Draw & Reveal conditionals:** **Mysticism** (`B015`), **Alchemy** Ab1 (`B032`), **Physics** (`B053`), **Empiricism** Ab1 (`B084`), **Astrogeology** Ab1 (`B106`), **Fission** Ab1 (`B087` showing opponent's revealed `[10]`!).
   * **Unseen Draw & Meld:** **Sailing** (`B008`), **Tools** Ab1 (`B011`), **Mathematics** (`B023`), **Optics** (`B027`), **Experimentation** (`B042`), **Atomic Theory** Ab2 (`B062`), **Corporations** Ab2 (`B080`), **Genetics** (`B093`), **Robotics** Ab2 **when it misses `factory`/`clock`** (`B097`), **Globalization** Ab2 (`B098`), **Software** Ab2 1st `[9]` (`B103`), **The Internet** Ab3 (`B105`), **Solar Sailing** (`B113`), **Collaboration** 1-card edge (`B090`).
   * **Unseen Draw & Tuck:** **Monotheism** Ab2 (`B024`), **Coal** Ab1 (`B046`), **Steam Engine** (`B049`), **Industrialization** Ab1 (`B056`), **Canning** Ab1 (`B058`).
   * **Unseen Draw & Score:** **Agriculture** (`B004`), **Clothing** Ab2 (`B007`), **Pottery** Ab1 (`B010`), **Currency** (`B020`), **Mapmaking** Ab2 (`B021`), **Optics** `[4]` (`B027`), **Gunpowder** Ab2 (`B037`), **Invention** Ab1 (`B040`), **Chemistry** Ab2 (`B052`), **Machine Tools** (`B057`), **Democracy** (`B064`), **Evolution** (`B072`), **Lighting** (`B074`), **Suburbia** Ab1 (`B089`), **Software** Ab1 (`B103`), **A.I** Ab1 (`B104`), **The Internet** Ab2 (`B105`).
   * **Pure Hand Draws & Sharing Free Draws:** **Oars** Ab2 (`B003`), **Domestication** (`B005`), **The Wheel** (`B009`), **Pottery** Ab2 (`B010`), **Tools** Ab2 (`B011`), **Writing** (`B012`), **Fermenting** Ab1 (`B019`), **Calendar** (`B022`), **Paper** Ab2 (`B031`), **Education** (`B034`), **Feudalism** Ab2 (`B035`), **Printing Press** Ab1 (`B043`), **Measurement** (`B051`), **Electricity** (`B071`), **Evolution** (`B072`), **Railroad** Ab2 (`B075`), **Antibiotics** (`B078`), **Quantum Theory** (`B082`), **Fission** Ab2 (`B087`), **Ecology** Ab1 (`B088`), **Satellites** Ab2 (`B091`), **Miniaturization** (`B096`), **Stem Cells** Ab2 (`B099`), **Sharing Free Draw** ([engine.ts](file:///C:/LLM/Workspace%20Gem/Innovation/src/engine/engine.ts#L479-L501)).
3. **Auto-Resolved Actions & Opponent Responses to Your Dogma (`CardActionNoticeModal`)**:
   * **Auto-pick (`0`/`1` candidate) or deterministic non-prompt actions:** **Archery** Ab2 (1 ach), **Domestication** (1 lowest/empty), **Clothing** Ab1 (1 color), **Road Building** (1 card), **Fermenting** Ab2 (0 green fallback), **Machinery** Ab2 (1 tower), **Medicine** Ab2 (1 ach), **Paper** Ab2 (1 leaf), **Alchemy** Ab2 (1 card), **Perspective** (auto-score remaining), **Coal** Ab3 (2nd buried card scored), **Pirate Code** Ab2 (1 crown), **Measurement** (auto-splay), **Chemistry** Ab2 / **Evolution** (1-card auto-return), **Classification** / **Specialization** (1 card / stolen list), **Combustion** Ab2 (bottom red), **Electricity** (auto-returns), **Railroad** Ab1 / **Satellites** Ab1 (distinct-age hand auto-return), **Mass Media** Ab1 (score-pile wipe totals), **Rocketry** (1 option), **Fission** Ab2 (0/1 top card), **Genetics** (buried cards scored), **Miniaturization** (1 card), **Robotics** Ab1 (top green), **Bioengineering** Ab1 (1 opp leaf), **Fusion** (1-card auto-score), **Climatology** Ab2 (1 top / score purge).
   * **Demand & Share outcomes on your turn:** What cards/effects opponents transferred, returned, exchanged, or shared during your Dogma (including post-prompt outcomes when *you* answer an opponent's Demand/Share prompt, such as drawing `[4]` after **Agriculture** or melding from AI's board on **Compass**).
4. **Standardized Failures / No-Ops (`CardActionNoticeModal`)**:
   * 0 vulnerable opponents on a Demand (`"No opponent has fewer {{icon}} icons (Demand had no effect)."`).
   * Vulnerable opponent lacks required target / empty zone / fails condition (including **Construction** 0-card hand, **Sanitation** both hands empty, and **Oars** only reporting failure if the victim had **0** initial `{{crown}}` cards).
   * Non-demand ability precondition unmet (empty hand/score/board, missing color/icon, empty deck to junk on **Sanitation** Ab2 / **Canal Building** `junk3`, 0 tucks on **Reformation** Ab2, empty hand on **Refrigeration** Ab2, 0 stolen on **Classification**, 0 transfer on **Optics**, Special Achievement **condition met** yet junked/already claimed).

---

## 4. Human-Readable Pop-Up Copy Examples ("What It Will Say")

Below are concrete examples of how each category reads to the player (`CardActionNoticeModal` always displays the causing Dogma card tile):

| Situation / Card | Header | Title | CardTile Shown | Details Box (Viewer-Known Card Names) |
| :--- | :--- | :--- | :--- | :--- |
| **Mysticism (`B015`) — Match** | `<Player> · Dogma` | `Dogma - MYSTICISM` | `MYSTICISM` | `"Drew & revealed SAILING [1] (green matched your board) — melded SAILING and drew OARS [1]."` |
| **Mysticism (`B015`) — Miss** | `<Player> · Dogma` | `Dogma - MYSTICISM` | `MYSTICISM` | `"Drew & revealed CLOTHING [1] (green not on your board) — kept in hand."` |
| **Empiricism (`B084`) — Hit / Miss** | `<Player> · Dogma` | `Dogma - EMPIRICISM` | `EMPIRICISM` | Hit: `"Chose Red & Blue; drew & revealed COMPOSITES [9] (red matched!) — melded and splayed red up."`<br>Miss: `"Chose Red & Blue; drew & revealed ECOLOGY [9] (yellow missed) — unsplayed yellow."` |
| **Physics (`B053`)** | `<Player> · Dogma` | `Dogma - PHYSICS` | `PHYSICS` | Match: `"Drew & revealed VACCINATION [6], CANNING [6], ATOMIC THEORY [6] — matching yellow colors! Returned all cards from hand."`<br>Distinct: `"Drew & revealed ATOMIC THEORY [6], CANNING [6], INDUSTRIALIZATION [6] — all distinct colors."` |
| **Robotics (`B097`) Ab2 — Miss vs. Hit** | Hit: `<Player> · Triggered by ROBOTICS`<br>Miss: `<Player> · Dogma` | Hit: `<CARD> Self-Executes`<br>Miss: `Dogma - ROBOTICS` | Hit: `<Melded Card>` (`SelfExecuteModal`)<br>Miss: `ROBOTICS` | Hit: `SelfExecuteModal` (`"Drew & melded SOFTWARE [10]..."`).<br>Miss: `"Scored top Green (SAILING [1])."` / `"Drew & melded STEM CELLS [10] (no {{factory}} or {{clock}} — did not self-execute)."` |
| **Clothing (`B007`) Ab2** | `<Player> · Dogma` | `Dogma - CLOTHING` | `CLOTHING` | `"Drew & scored METALWORKING [1], AGRICULTURE [1], MASONRY [1] for exclusive colors (red, yellow, blue)."` *(Redacted to `3 [1]` for opponents.)* |
| **Writing (`B012`) / The Wheel (`B009`)** | `<Player> · Dogma` | `Dogma - WRITING` / `Dogma - THE WHEEL` | `WRITING` / `THE WHEEL` | `"Drew ARCHERY [1], POTTERY [1]."` / `"AI Bot (Share): Drew 2 [1] card(s)."` |
| **Pottery (`B010`) Ab1 + Ab2 (Aggregated)** | `<Player> · Dogma` | `Dogma - POTTERY` | `POTTERY` | `"Returned ARCHERY [1], MASONRY [1] and scored TOOLS [2]. Drew DOMESTICATION [1]."` |
| **The Pirate Code (`B044`)** | `<Player> · Dogma` | `Dogma - THE PIRATE CODE` | `THE PIRATE CODE` | `"AI Bot: Transferred AGRICULTURE [1], CALENDAR [2], OPTICS [3] to your score pile."` *(Third-party viewers see `[1], [2], [3]`.)* |
| **Metalworking (`B002`)** | Opp: `OpponentMoveModal`<br>Turn: `CardActionNoticeModal` | `Dogma - METALWORKING` | `METALWORKING` | Turn: `"Revealed & scored 2 card(s) with {{tower}} (ARCHERY [1], MASONRY [1]); revealed WRITING [1] (no {{tower}}; kept in hand)."`<br>Opp/Recap: `"AI Bot: Revealed & scored 2 card(s) with {{tower}} ([1], [1]); revealed WRITING [1] (no {{tower}}; kept in hand)."` |

---

## 5. Privacy & Hidden-Information Rules for Pop-Up Copy

Pop-up text must **never** leak hidden card fronts:

| Zone / Event | Activating Owner / Participant Sees | Non-Participating Opponent / Recap Sees |
| :--- | :--- | :--- |
| **Card drawn into your own hand** | Exact name + `[Age]` in details text | `[Age]` only (e.g., `"Drew 2 [1] card(s)"`) |
| **Card drawn & scored / returned from score** | Exact name + `[Age]` in details text | `[Age]` only (`"Drew & scored [4]"`) |
| **Card revealed (`reveal_hand`), melded, or tucked** | Exact name + `[Age]` in details text | Exact name + `[Age]` (publicly visible!) |
| **Demand transfer into your hand or score pile** | Exact name + `[Age]` (for both victim & recipient via `viewerMessages`) | `[Age]` only for third parties |
| **Opponent hand/score exchange or return** | Exact names only for cards entering/leaving *your* own hand/score | Count + `[Age]` only for third parties |

---

## 6. Quick Audit Checklist for Any Card

Before adding or modifying any Dogma card, verify these 6 questions:

1. **Opponent (`!== 'off'`)**: Will `OpponentMoveModal` show only the source `<CardTile>` plus a complete, public-safe summary once AI prompts settle? (And `SelfExecuteModal` if it self-executes, never `RepeatDrawModal`?)
2. **Opponent (`'off'`)**: Are **all** opponent modals suppressed (`OpponentMoveModal`, `SelfExecuteModal`, and any failure notice), showing only `AchievementPopupModal` (if enabled) and human `DogmaPromptModal`?
3. **Recap**: Does Pass & Play Recap match Opponent `'off' | 'dogma' | 'full'` identically, hide secret card names from non-participants, and keep the active player's own pre-handoff events out of `Recap`?
4. **Player Turn (`playerTurnPopups`)**: Does the card emit **one** `CardActionNoticeModal` showing the activating card `<CardTile>` and a text details box naming all viewer-known outcomes (draws, reveals, melds, tucks, steals, scores, returns, repeat-draws, auto-picks, Demand/Share results, Free Draws, or precondition failures), gated by `playerTurnPopups`?
5. **No Spam**: Do explicit `Decline`/`Skip` clicks, unmet Special Achievement board conditions, unmet card win conditions, Demand-conditional Ability 2 skips, and parent-step logs already covered by `SelfExecuteModal` stay **silent**?
6. **Aggregation**: If a single Dogma activation triggers multiple non-`SelfExecute` informational/failure lines, do they collapse cleanly into **one** `CardActionNoticeModal`?
