# Innovation 4th Edition

A fan-made digital adaptation of *Innovation* (4th Edition) by Carl Chudyk.

> This is an unofficial, non-commercial fan project created with permission from Asmadi Games. It is not affiliated with, endorsed, or supported by Asmadi Games or designer Carl Chudyk. *Innovation* is a trademark of Asmadi Games. All game rules, card names, and concepts belong to their respective owners.

I hope you have as much fun playing this as I did making it. Special thanks to Asmadi Games for letting me make this adaption, as well as everyone who play tested this for me. Let me know if you can defeat the Expert level AI, I'd like to know how it holds up.

## Play Online / Install as PWA

- **Live Web App & PWA**: https://citrussquid.github.io/Innovation/
  - **All devices**: Click the "Install app" button on the main screen
 
## Standalone Offline `.html` Download

- Download the self-contained single-file HTML directly from the repo, right click and save from the Github Pages link above, or use **Settings → Save Offline HTML** inside the app.
- Note that Android's "HTML viewer" and the iOS Quick Look disables Javascript on load.

## Features

- **Game Modes**: **1v1**, **3p FFA**, and **2v2** variants.
- **Fair, Non-Cheating AI**: Both rule-based Heuristic and `TD(λ)` neural network AI tiers do not have access to hidden information.
- The **Expert TD AI** is the strongest model. Very Easy, Easy, Medium, and Hard scale search depth and non-achievement temperature. This results in an ELO of around 755 to 1,670 1v1 Elo. Heuristic (1,067 Elo) is a legacy AI. 
- **Local Pass-and-Play & AI vs AI**
- **Offline**: Functions entirely offline as an all-in-one `.html` file or installed PWA. AI weights are bundled. Saves in `localStorage` or `.json` files.
- **Mobile and Desktop**: Separate layouts for mobile (vertical) and widescreen desktop/tablet viewports.
- **AI Arena**: Accessible through the About menu, allows AI vs AI matches in a semi-headless mode. Final game state may be viewed by clicking the matches.
  
## Development & Building

**Prerequisites:** Node.js (v20+)

```bash
npm install
npm run dev      # Start local dev server
npm run lint     # TypeScript check
npm test         # Run engine unit tests
npm run build    # Build PWA + single-file dist/index.html
```

## AI Training & Benchmarking

- New AI weights may be trained. See [TD_TRAINING_GUIDE.md](./TD_TRAINING_GUIDE.md) for more information.
- Training is via the CLI (`npm run train:td`) or standalone `trainer.html` (`npm run train:gui`).
- There is an inbuilt **AI Arena** under **About → AI**, where you can click on completed matches to visualize their final state.
- Training a new 50k TD model takes ~3.5–7.5 hours per variant on a modern multi-core CPU (`npm run train:td` with `--workers`) and must be done separately for each game mode (`1v1`, `1v1v1`, `2v2`).
- **Counterfactual Card Strength Ranking**: Evaluate individual card strength via paired-seed counterfactual self-play (`npm run rank:cards`), exporting an interactive standalone `.html` tier list and card inspector. See [CARD_RANKING_GUIDE.md](./CARD_RANKING_GUIDE.md).
