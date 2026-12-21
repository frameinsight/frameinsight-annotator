# Feature Benchmark and Dataset Builder

[Download the practice project](https://github.com/frameinsight/frameinsight-annotator/releases/download/v3.14.0/practice-project.zip). From the project library, choose **Restore a backup**, select the ZIP and open **Practice studio**. Everything in the example is synthetic.

## Door reviewer

1. Open **Feature Benchmark → Door crossings**. The practice assignment already has a threshold. For a new assignment, click both ends of the doorway and use **Reverse IN** if necessary.
2. Play the clip. Press **I** for entry, **O** for exit and **U** when unsure. Mark the instant the person's ground position crosses the threshold. A turn before the line counts as zero. A full crossing followed by a return counts twice. Set group size first for simultaneous crossings.
3. Use the arrow keys to step, **−3 s** to replay and the event list to correct or delete entries. Resolve unsure marks. The practice figure enters near 15 seconds and leaves near 45 seconds.
4. Select **Mark reviewed** for the period you actually watched, even if it was empty. The end frame is excluded. For missing footage use **Exclude a gap** and record why. Clicking a timing warning selects a suggested range. Check both endpoints before accepting it.
5. Choose **Validate & freeze**, then **Truth ZIP**. Return that file to the lead. A new revision preserves earlier scores.

![Practice crossing and review controls](door.png)

## Count reviewer

Open **Zone count**. For a new layout click three or more vertices, drag a point to adjust, or enter normalized coordinates. Add targets for other areas. Define who owns shared edges. Use the same ground-position rule throughout. For true queue length, exclude people walking past. For seating, count seated people only.

Enter each target at the displayed sample, then choose **Next sample**. Blank means unfinished. **0** means you looked and found nobody. Choose **unknown**, **not visible** or **missing** explicitly. **All empty** affects one observation. Undo reverses it. The requested time can differ from the nearest actual frame. Earlier frames win ties.

For approved training reviews, **Check linked tracks** shows whole-camera counts and the distinct linked total from existing camera sessions. First verify the offsets using a shared event. Missing coverage or ambiguous identities prevent a unique total. Confirm any differences manually. These hints never populate the grid.

![Practice observation grid](counts.png)

## Staffing and dataset reviewer

For **Kitchen staffing**, mark the starting count with **0**, **1**, **2** or a larger number. Enter each change on its first frame. An interval includes its first frame and excludes its end. **Unknown** breaks the continuous run. Use **Confirm end** or **Close after frame** before freezing. Use kitchen occupancy to count everyone. Staffing requires verified staff.

For tables, use different anonymous visit IDs for parties and individuals. Mark incomplete starts and ends. Use the queue visit span from joining until service or abandonment. Use a separate visit for later departures. For opening hours use separate staff and customer targets and cover the entire monitored period. Sample clips cannot establish daily hours.

For the training exercise choose **Dataset Builder → Training samples → crops → Head → Headwear**. Enable head crops for this synthetic exercise. Preview the samples. The figure has a cap before 30 seconds and removes it afterward. Check the image and label before **Approve & next**. Export approved examples only. Re-selecting the same sampling options restores their approvals.

![Timed headwear crop and sample review](samples.png)

- **Images & folders** accepts PNG, JPEG and WebP stills with a shared recording time. Use separate batches for different sources. Classify the whole image. Video boxes come from the regular annotation editor.
- For YOLO or COCO check every relevant box across the full frame. Confirm negatives individually. Check automatically interpolated boxes. Skipped, hidden or rejected crops do not supply negative labels.
- MOT needs a single selected class, constant frame rate, numeric track IDs and all frames in a short assignment. The first exported frame is 1. The manifest retains original indices.
- Crop padding is a fraction of width and height. Classification folders use stable codes mapped in the manifest. Review the near-duplicate links there. MOT preserves repeated frames for sequence continuity.
- Use approved reference data for sensitive labels. Choose unknown or decline when appropriate. Apparent estimates and verified references are separate. Never enter names. A verified reference needs a source.
- Frozen training crossings produce source ranges with offsets. They cannot supply object boxes.

## Lead

1. Add the original recording with **New video** and wait for indexing. In **Feature Benchmark** enter the site, camera, session, local recording start and UTC offset. Use explicit site and date conventions for every operator. Confirm the source partition before registering it. Only lead-approved original training material is eligible for Dataset Builder. Unknown, validation, test and derived sources are blocked. Keep regression recordings in validation.
2. Pick a preset, a half-open source range and a schedule. For long aligned recordings, use the same seed and opening-hour offsets to draw one ten-minute window in each sixth of the day. Create a task for each selected range. Keep challenge footage separate. Start with short clips and monitor free disk space for exact frame caches.
3. Draw and verify the layout. **Assignment ZIP** locks the task definition. Give three reviewers the same first exercise and the original media through approved storage. On another machine add the exact original, select it, enter a reviewer ID and use **Open an offline package**. The file hash and timestamps must match. Keep truth, predictions and developer storage separate. A local UI cannot enforce staff permissions.
4. Import each returned truth ZIP the same way. Repeated submissions are recognized. Compare independent answers under **Compare reviews**. Exact agreement counts matching marks divided by distinct marks including multiplicity. Event F1 also allows timing differences. Choose which column to use for each target, create a lead draft, resolve individual discrepancies and freeze it. Recheck disagreements and assignments marked for double review. The assignment ID gives a roughly 10% random sample. Treat 95% as a review goal only with enough examples.
5. For predictions, download the template from a frozen task. Set model version, sampling rate and preprocessing. Keep all identifiers. Times use integer microseconds from the first decoded presentation timestamp. Each row needs a unique string ID, target ID and `at_us`. Events add `direction` of IN or OUT. Count templates use requested times and require a value including explicit zero or null. Intervals add exclusive `end_us` and `value`. Import under **Load prediction JSON**. Use the filters and result buttons to inspect errors. The report includes the run and frozen snapshot ID. In the assignment list choose **Combine clip scores** to pool disjoint event or count runs. Competing revisions of the same period are rejected.

![Prediction review using a synthetic frame](review.png)

Event matching is one-to-one within the same reviewed window, target and direction, with a two-second inclusive tolerance. It maximizes matches before minimizing absolute timing error. Offsets equal prediction minus human time. Undefined ratios show N/A. Unknown reference counts do not enter accuracy. Abstentions reduce coverage and cannot earn exact matches. Count MAE uses numeric pairs only.

## Running locally and recovery

From a source checkout with the repository dependencies installed, use the following commands. Set `FRAMEINSIGHT_DATA` to a separate private directory for practice.

```sh
npm --prefix frontend run build
python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8765
python packaging/benchmark_practice.py /tmp/practice
python -m backend.app.benchmarks benchmark-truth.zip predictions.json
python -m backend.app.benchmarks.v5 "$VALID" "$KIT" "$PREDICTIONS" "$REPORT" "$ALIASES"
```

The last command is restricted to the lead's authorized validation copy. Supply a JSON object mapping lowercase legacy aliases to exact canonical names. This adapter reads only the manifest, scheduled validation pairs and supplied JSON. It checks frozen timestamps and tick totals. Only this legacy format interprets absent sparse zone keys as zero.

Before upgrading, make a native backup including originals. The additive SQLite migration creates a separate `projects.sqlite3.before-lab-*` snapshot for existing databases. Native backups retain task definitions, submissions, reviews, source restrictions and prediction runs. Keep original still images separately and reattach them after moving machines. Annotation JSON v3 contains only the existing annotation workflow.

For rollback close all instances, preserve the complete current data directory including SQLite sidecars, and restore a copy of the pre-upgrade directory with the previous installer. If using the automatic snapshot, copy it as `projects.sqlite3` into a separate copy of the matching data directory without newer WAL or SHM files. Keep the newer database for later recovery. Old versions cannot display new workspaces or enforce their source restrictions.
