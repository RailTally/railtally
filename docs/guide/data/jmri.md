# JMRI DecoderPro and OperationsPro

RailTally and [JMRI](https://www.jmri.org/) can share your equipment: DecoderPro's locomotive roster, and OperationsPro's cars and engines. Bring them into RailTally, and send RailTally's details back.

- JMRI stays in charge of CVs. RailTally never reads, shows or changes them, and never writes into JMRI itself (you always copy the files).
- When you send details back, the CVs in the roster you upload pass through untouched, so the export always carries the CVs JMRI has right now.
- Files you upload aren't kept whole. An imported roster keeps only what RailTally read from it. An OperationsPro zip keeps only its car, engine and settings files (even when it's your whole JMRI profile).
- A zip for **Back to JMRI** is deleted once you've downloaded the export. It also goes after a day, or once you've chosen three newer zips. If it's gone, choose the zip again.
- A zip with a file named like a path outside it (starting with `../` or `/`, say) is refused.

## Importing a roster

**Import → JMRI tab → DecoderPro roster → From JMRI → Choose file.** Pick `roster.xml` from the `roster` folder of your JMRI profile (a single loco file such as `NS_3052.xml` works too).

![The JMRI roster preview](/screenshots/jmri-import.webp){.shot}

The preview lists every loco with a badge:

| Badge                 | Means                                               |
| --------------------- | --------------------------------------------------- |
| **Linked**            | Imported before; it will be updated                 |
| **Matched**           | Same road name and number as one of your locos      |
| **Needs your choice** | RailTally isn't sure; skipped unless you pick       |
| **New**               | Not in RailTally yet; can be added as an owned loco |

Each row has a menu: update one of your locos, add it as a new loco, or skip. Pick the scale for new locos (JMRI doesn't record it). Then **Import**. Undo is under Past imports.

### What changes

- For locos you already have, only the **DCC address, decoder, DCC/sound status and function labels** come from JMRI. JMRI wins for those: a value you've typed into RailTally is replaced by JMRI's. The preview says how many filled-in values will be replaced; choose **Skip** for a loco to leave it alone. Road name, number, maker and model are never changed.
- Matching never guesses: same road name and number (leading zeros count), with the DCC address breaking a tie. Anything less certain is "Needs your choice".
- A decoder that isn't in your decoder list is left out, with a warning.
- Each loco stays linked to its JMRI entry, so importing again updates instead of duplicating. Pressing **Import** twice (or again after a lost connection) imports once. The same goes for OperationsPro imports.

## Sending changes to JMRI

**Import → JMRI tab → DecoderPro roster → Back to JMRI → Choose zip.**

1. Zip the `roster` folder of your JMRI profile (with `roster.xml` and the loco files) and choose the zip. A zip of the whole profile folder works too.
2. The preview lists locos in JMRI that will change (road name, number, maker, model, "RailTally ID: added"), and your locos JMRI doesn't have yet, with tick boxes.
3. **Download zip** and follow `READ-ME-FIRST.txt` inside: close JMRI, back up its roster folder, copy the files in.

### Rules

- Only RailTally's own fields are written (road name, number, maker, prototype model), and only where JMRI's text doesn't already mean the same thing.
- DCC address, decoder, function labels and CVs stay exactly as JMRI has them; every other byte of each file is unchanged. Only changed files are in the zip.
- New locos get a fresh file with no CVs (read them from the decoder in DecoderPro). Their roster ID is the reporting mark plus number, with -2, -3 when that's taken.

## OperationsPro: importing cars and engines

**Import → JMRI tab → OperationsPro cars and engines → From JMRI → Choose file.** The best choice is a zip of the `operations` folder of your JMRI profile (Help → File Locations shows where it is), because it includes your scale and length unit. `OperationsCarRoster.xml` or `OperationsEngineRoster.xml` on its own works too. If the car or engine roster in your zip can't be read (damaged, or a different file saved under that name), RailTally refuses the whole zip and names the file: fix it in JMRI and zip the folder again. The same goes for **Back to JMRI**.

![The OperationsPro import preview](/screenshots/jmri-ops-import.webp){.shot}

Cars are matched to your rolling stock and engines to your locomotives, with the same badges and rules as the roster import. Cars that aren't in RailTally show **Not in RailTally** and are left out unless you pick **Add as a new car**.

- Only **empty** fields fill in: car type (OperationsPro names like HopGrain are understood), locomotive model, length, weight, built date and colour. Anything you already have stays, so JMRI's calculated weights never replace your measured ones.
- Locations, loads, kernels, consists and trains stay in JMRI.

## OperationsPro: sending changes and new cars

**Import → JMRI tab → OperationsPro cars and engines → Back to JMRI → Choose zip.** Zip the `operations` folder and choose it.

1. The preview lists the cars and engines that will change, then **your cars and locos JMRI doesn't have**, each with a tick box (and Tick all). Items JMRI can't take yet are greyed out with the reason.

   ![The OperationsPro export preview](/screenshots/jmri-ops-export.webp){.shot}

2. **Download zip** and follow `READ-ME-FIRST.txt`: close JMRI, back up the operations folder, copy the files in.

### Rules

- Only fields RailTally has a value for are written; only changed files are in the zip.
- JMRI needs a road name, number and length, plus a car type (cars) or model (locos). Items missing one are listed with the reason.
- JMRI allows one car per road name and number.
- New locos are Steam when their model has a wheel arrangement like 4-8-4, otherwise Diesel. Change it in JMRI if needed.
- Zip one profile's operations folder: a zip holding two side by side is refused, so one layout's settings never mix with another's cars.
- No cars in JMRI yet? Zip the operations folder anyway (it may hold only Operations.xml): RailTally starts the car and engine files.
