# Service log

Keep track of cleaning, oiling and checks, and get a reminder when the next one is due. This is for the routine upkeep you do again and again: cleaning wheels and pickups, oiling gears and rods, checking couplers. (A repaint, a decoder install or a repair that changes the model is still a [modification](modifications).)

::: info Since 0.10.0
A service record never changes the model and never counts toward what it cost or what it's worth. If you paid someone for the work, the charge can go in Spending (see below). It isn't sent anywhere either: not to the community catalog, not to Claude unless you ask it.
:::

## Jobs

A **job** is a task you name yourself, with how often it repeats and which models it covers. For example: "Clean wheels and pickups", every 6 months, locomotives.

1. Open **Service** in the sidebar, then the **Jobs** tab.
2. **Add a job**, or **Add the starter set** for three common ones (clean wheels and pickups, lubricate gears and rods, clean and check car wheels). Edit or remove them any time.
3. Pick **Covers**: the models you _own_ in one category. To narrow it, choose a tag (say "Show layout"), and only models with that tag are covered. To leave some out instead, use **Leave out models with this tag** (say "Display only", from 0.10.1): everything else in the category stays covered. You can use both, and a model with both tags is left out. While a job does that, those two tags can't be merged into one. Packs, and models that are sold, wishlisted or in the trash, are never covered.
4. **Last done (or count from)** is where counting starts for models that have no record yet. It starts as today, so nothing shows as overdue the day you make a job. If you know you cleaned everything in June, enter that date and the first reminders arrive on schedule.

![The Jobs tab](/screenshots/service-jobs.webp){.shot}

Intervals are whole months. A job that falls on the 31st of a month with no 31st is due on the last day of that month.

![The Service page: what is overdue or due soon](/screenshots/service.webp){.shot}

## What's due

The **Due** tab lists every model that is overdue or due in the next 30 days, soonest first. Switch on **Show everything** to see the rest. Pick a job above the list to look at one job.

- **Done today** records it with today's date.
- To mark a whole fleet after one evening at the workbench, tick the models, choose **Mark done…**, and pick the day. Each one gets its own record.
- The same list, the five soonest, shows on **Home** once something is due. Home says nothing about service until then.

"Today" is your collection's own time zone (Settings → Collection), so a late evening isn't counted as tomorrow.

## On an item's page

![The Service card on a locomotive's page](/screenshots/service-card.webp){.shot}

Each model that a job covers has a **Service** card showing every job that covers it, when it was last done and when it's next due, and **Done today** next to each. Under it is everything recorded for the model.

## When someone else does the work

::: info From 0.10.1
:::

Set **Done by** to **Someone else**, give their name or shop, and add what they charged if you like. The amount shows on the model's Service card and is counted in [Reports → Spending](../reports/) in the **Service** column, in the year the work was done. It doesn't change what the model cost or what it's worth, on its page or on the insurance report.

If you mark several models done at once from the **Due** tab, the amount is the whole bill and is split evenly over them.

::: warning Don't count one bill twice
If the bill is already on an order, or on a modification (a repair that changed the model), leave the service cost empty.
:::

## Recording and fixing

- **Record a service** is for something that isn't one of your jobs ("Replaced a pickup"): type what you did, the day, who did it and a note.
- The pencil edits a record's day, who and note. The bin removes it, and the next due date goes back to what it was.
- The **⋯** menu next to a job has **Switch off for this model**, for a display piece you never run. Switch it back on there too.

## Asking Claude

With a read-only API token, Claude can answer "what's due this month?" and "which locomotives are overdue for cleaning?" (see [Claude and other assistants](../assistants/)). It can look, but it can't record a service, make a job or switch one off. Those you do in RailTally.

## Your data

- Service records are part of **Export everything** (`service-records.csv`) and of every backup.
- They are private. They are not part of anything you send to the community catalog.
- RailTally never reads or stores a decoder's CVs, and the service log doesn't change that: "Reprogrammed the decoder" is only a name and a date. Nothing is read from or written to JMRI.
