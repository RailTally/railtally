# Series checklists

A series is a maker's numbered list: Micro-Trains' state cars (#1 Delaware, #2 Pennsylvania …), the president cars, a yearly Christmas car. RailTally keeps the list, and works out from your items which places you have, have on order, want or are still missing. Nothing about what you own is stored on the series, so it never falls out of step with your collection.

## The Series page

Open **Series** in the menu. Each series shows how far along you are: **3 of 12** for the main run, with how many are on order, wanted, missing and how many extra copies you have.

![The Series page: State Cars, 7 of 16 in the main run and 1 of 2 specials](/screenshots/series.webp){.shot}

Open a series to see its places as a grid, each coloured by what you have:

- **Have**: you own at least one copy.
- **On order**: a copy is preordered and you don't own one yet.
- **Wanted**: a copy is on your wishlist.
- **Missing**: none of these.

![A series' places as a grid, coloured by have, on order, wanted and missing, with two specials](/screenshots/series-page.webp){.shot}

Copies beyond the first are **extras** ("1 extra"). Sold, traded and lost cars, and cars in the trash, don't count. Above the grid, **Paid for the cars you own** adds up what the owned copies cost, as [What an item cost you](../money/orders#what-an-item-cost-you) works it out; a car whose cost isn't known is left out and counted under it. **Show the cars** opens your item list filtered to the series, and the **Series** filter on the item list does the same from there. **Not yet owned**, **Have** and **Extras** narrow the grid.

## Adding a series and its places

- **New series** on the Series page, or Lists → Series. A series has a name, an optional manufacturer and a description; the manufacturer can be set, changed or cleared later from Lists → Series. A series can be renamed, hidden, merged and moved to the trash like other lists.
- **Paste a list** adds many places at once, one per line: `14 Ohio`, `#15 Louisiana`, `16. Indiana`, `17–Mississippi`, or a number, a tab and the name (as copied from a spreadsheet). A line without a number adds an unnumbered place (the locomotive of a series, say). A number made only of letters needs a `#` in front or a tab after it: `#DC District of Columbia`. A hyphen inside a number stays part of it when a name follows: `14-A Ohio` is place 14-A, while `14-Ohio` is place 14. Places the series already has (the same number, or an unnumbered place with the same name) are left as they are, so you can paste the maker's whole list; the dialog says what it will add and what it leaves out before you add.

![Paste a list: the preview says it adds four places and leaves out one the series already has](/screenshots/series-paste.webp){.shot}

- **Add a place** in the ⋯ menu adds one.
- **Part of a series?** on the [item form](./items#adding-an-item), when you add a car or edit one: pick the series and type its number there. A new number adds the place, named after the catalog entry.
- The **Series** and **Series #** columns of a [spreadsheet import](../data/spreadsheets#series) add places and put your cars in them in one go.

## A place and its cars

Click a place to edit its number, name and kind, see the catalog entries in it and your copies of them, and add a car:

![A place with two catalog entries, the first release and a rerun, and the three copies you own](/screenshots/series-place.webp){.shot}

- **Add a car you have** searches your items by name or number and puts that car's catalog entry in the place. Every copy of that catalog entry counts toward the place, not just the one you picked.
- A **rerun** (another product number for the same car) goes in the same place as another catalog entry. The place still counts once; each catalog entry shows how many of it you own.
- One catalog entry can fill only one place in a series. Putting it in a second place is refused and names the place it's in. It can be in places of different series (a car in both "State Cars" and a regional series).
- The unlink button takes a catalog entry off the place; your items aren't changed.
- **Move place to trash** removes a place; it's listed in Settings → Trash as a **Series place** and can be restored there with its cars.

The item page shows the places its catalog entry fills, such as **#14 of State Cars**, with a link to the series.

## Special runs

Some cars belong with a series without being part of the main run: the territory cars that came with the state cars but were sold only to N Scale Collector Society members, or a convention car. Mark such a place as a **Special run**, with a note saying why ("NCS members only"). Specials are counted on their own line (**Specials 0 of 2**), so a missing special never makes a finished main run look unfinished, and they keep their place in the grid with a **Special** badge. When you paste a list, the **Special run** switch applies to every place in that paste.

## Printing a checklist

**Print** on a series' page makes a PDF of its places to take to a show: a filled box for places you have, **O** for on order, **W** for wanted, and an empty box to tick for the ones you're still hunting. Special runs get their own grid under the main run. **Print checklists** on the Series page prints every series that isn't hidden, one after another. The paper is Letter or A4, from your collection's units. For a printed list of the cars themselves, use **Print** on the [items list](./items#printing-the-list).

## From the item form

New item and an item's **Edit** page have a **Part of a series?** tick box (not for a lot of identical items). Tick it, pick the series (or type a new one) and type the car's number as printed: `14`, `14A`, `DC`. Leave the number empty for a car without one; it gets an unnumbered place named like the catalog entry.

- The place belongs to the catalog entry, not just this copy, so every copy of it counts, and ticking the box on a car without a catalog entry makes one.
- A number the series doesn't have yet adds the place. A number it has puts the car there, next to any rerun already in it.
- Changing the number moves the car to the new place; the old place stays, as missing or with its other cars. Unticking takes the car out of the series the same way.
- The form changes one series. If the catalog entry is in others too, the form lists them under **Also in**; change those on the Series page.
- Picking a catalog entry you already have on the form (**Use this**, or from the community catalog) fills the box in with the place that entry already has, so you can see it before you change anything.
- A car whose place is in the trash can't be moved by the form: restore the place, or take the car off it, first.
- If the series place can't be set (that trashed place, say), the item is still saved and a message says why. Fix the place from the item's **Edit** page or the Series page; don't add the item again.

## Copying a series from the community catalog

With the [community catalog](../lists/catalog) turned on, **Find in the community catalog** on the Series page searches the series other collectors have shared. Each result shows how many places it has and how many of its cars you already have. **Copy** adds the series with all its places:

- Cars you have are put in their places. The others show as **Missing**: nothing is added to your catalog for cars you don't own.
- When you later add one of those cars from the community catalog, it goes into its place by itself.
- If you already typed the series in yourself, open it and use **Link to the catalog's copy** on its **Community catalog** card instead. Places are matched by number (or by name for unnumbered ones), the catalog's places you don't have are added, places only you have stay, and anything that differs is shown with **Apply** or **Keep mine**.
- A copied series can't be merged into one of your own, so its link to the catalog isn't lost. Merge yours into the copy instead.

### Keeping a copied series up to date

- **Check for updates** on the series' **Community catalog** card asks the catalog for changes. New cars you already have go into their places by themselves. Anything else the catalog changed (a new place, a renamed or renumbered one, a place it took out) is shown with **Apply** or **Keep mine**. Applying a removal moves your place to the trash; the cars in it stay in your collection.
- Only what the catalog changed is shown, so a name you chose to keep isn't asked about again.
- If you fixed something yourself (a number, a name, a note, a new place, or a car from the catalog put in a place), the card lists it under **You changed these**. Tick what to share and press **Suggest these changes**; a person reviews it. **Don't suggest** hides one.
- If the catalog changed since you last checked, your suggestion is refused: press **Check for updates**, then suggest your changes again.

## Sharing a series in the community catalog

If your administrator has turned on sending to the [community catalog](../lists/catalog), a series' page has a **Community catalog** card. **Send to the community catalog** shares the list itself, so other collectors can copy it instead of typing it in: the series' name, its maker and its places (numbers, names, special runs and their notes). A person reviews it before it's published.

- The series needs a maker that's on the catalog's lists, and at least one place.
- A place goes with its car only if that car came from the community catalog. Cars you added yourself stay behind (the dialog lists them): send them to the catalog first if you want them linked.
- Cars you sent to the catalog yourself count once RailTally hears they were approved. Opening the series' page, and pressing **Send to the community catalog**, ask for those answers first. Cars still waiting for review are listed separately: wait for the review, then send the series.
- A special run's "why it's special" note goes with its place and will be public: the dialog lists each one before you send. Your description, which cars you own, what you paid and your items' notes are never sent.
- While it waits, **Check for an answer** asks for the reviewer's answer. If the reviewer didn't publish it, their note is shown and you can fix the series and **Send again**.
- Once it's published, anything the reviewer changed (a name, a number, a note) is shown with **Apply** to take the catalog's version or **Keep mine** to leave yours.

## Asking Claude

With [Claude connected](../assistants/), you can ask about your series: "how far along am I with the state cars?", "which state cars am I still missing?" or "make me a list of what to look for at the show". Claude sees the same counts as the Series page, place by place, including reruns and extra copies. It can only read series: adding places or putting cars in them is done here.
