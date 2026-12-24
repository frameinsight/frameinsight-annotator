# Frameinsight

**Annotate video, keep identities consistent, and review the result before export.**

[![Release](https://img.shields.io/github/v/release/frameinsight/frameinsight-annotator)](https://github.com/frameinsight/frameinsight-annotator/releases/latest)
[![MIT License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/frameinsight/frameinsight-annotator?style=flat)](https://github.com/frameinsight/frameinsight-annotator/stargazers)

Frameinsight is a local video annotation app for detection and tracking datasets. Draw a box, skip ahead, and adjust it; editable interpolation fills the frames between your corrections. One tracked object can have any number of named box classes, each with independent geometry. Manual annotation works offline without a GPU or model downloads.

Open a project to use [Feature Benchmark and Dataset Builder](docs/benchmark/README.md). Practice with a synthetic one-minute recording, exchange human reviews offline, score predictions and export reviewed training examples.

## Download and install

| Platform | Download | Installation |
|---|---|---|
| Windows 10 / 11, 64-bit | [Window_setup.exe](https://github.com/frameinsight/frameinsight-annotator/releases/latest/download/Window_setup.exe) | Open the installer, then launch Frameinsight from the desktop or Start menu. |
| Debian 12+ / Ubuntu 24.04+, 64-bit | [Latest Debian package](https://github.com/frameinsight/frameinsight-annotator/releases/latest) | Download `frameinsight_<version>_amd64.deb`, open it with your software installer, then launch Frameinsight. |

The installers include the app and its runtime. No Python, Node.js, terminal setup, GPU, or model is needed for annotators. Packages are currently unsigned; see the [Windows guide](docs/WINDOWS.md) and [Linux guide](docs/LINUX.md). Release assets include SHA-256 checksums and an update manifest.

Installed copies check for updates whenever Frameinsight starts. A newer stable release is downloaded, checksum-verified, installed, and the app reopens automatically—no Update button is required. Windows updates run silently; Debian/Ubuntu may ask for administrator authorization through the system prompt. Offline or failed checks leave the current app usable. Projects stay outside the program folder. Install 3.10.2 once to enable this behavior for future releases; older versions still need their existing update flow. Source checkouts are never replaced automatically.

## A simple annotation workflow

1. Choose **New project**, enter its name and class names (one per line). Open the project, choose **New video → Single video**, and upload a video or enter its local path.
2. Go to the first frame where an object appears. Press **N** for a new track, choose a class, and draw its box. A free numeric ID is assigned automatically.
3. Move forward with **F** or **Shift+F**, then move or resize the box. Interpolation fills between your drawn/corrected boxes. Inspect the in-between frames and correct any drift.
4. Keep the same track selected to annotate another class. Choose its class button and draw, or open **Copy to class…**, choose **Source class** and **Target class**, then click **Copy boxes**. Existing target boxes are kept. Adjust the copies at keyframes.
5. Use track or class eyes to hide clutter without deleting labels. **Delete range** removes only the selected class. **Restore range** repairs accidental gaps without redrawing every frame.
6. Edits save automatically. **Ctrl+S** saves explicitly. **Ctrl+Z** undoes a complete action, including its generated boxes.
7. Choose **Finish → Review in editor** to check the existing canvas playback at **0.125×, 0.25×, 0.5× or 1×**. Correct mistakes, click **Finish → I reviewed — continue**, then choose coverage and **Run annotation validation** on the **Validate & export** page. Export annotation-only JSON after a pass.

Interpolation and background dimming are always on. The app fills between corrections and keeps the selected track's boxes bright while dimming the surrounding picture.

Read the [beginner guide](docs/USER_GUIDE.md) or [shortcut list](docs/SHORTCUTS.md). Every essential shortcut has an on-screen control.

### Correct a track ID

Right-click a box or its label, or select a track and use the icons beside **Tracks**. **Split track** starts a new ID at the chosen frame across all classes. **Merge tracks** combines a second track into the selected ID within the same video. Review the frame counts before confirming. Use **Ctrl+Z** to undo either action. [See examples and camera linking rules](docs/USER_GUIDE.md#split-or-merge-tracks).

### Describe tracked objects with attributes

Open **New project** or **Project settings → Object types & attributes**. Use **Add object type** to create a category such as Vehicle, then **Add attribute** for each question. The same box classes remain available to all object types. Projects without object types keep the simple drawing workflow.

For a black-cap dataset, choose **Use person template**. Keep the Person box to locate the wearer. Add a separate Cap box class only if you also need the cap’s own location.

1. Press **N**, draw a box and select **Attributes** on the right. **A** switches panels in the single-video editor. New tracks automatically use the only configured type. For multiple types or existing tracks, choose one in the panel.
2. On the first applicable frame, choose **Wearing cap → Yes → Black**. At the frame where the cap comes off, choose **No**. The color question disappears. Click a numbered diamond to revisit a change.
3. Use **Entire track** for a stable answer, **From this frame** for a value that lasts until another change, or **This frame only** for a single observation. **Clear** leaves the answer blank. The curved arrow removes a timed change and restores the previous value.
4. Use **Unknown** when you cannot tell, and **N/A** when a question does not apply. Both count as deliberate answers. Leave verified gender unknown unless verified information is available. Apparent age is an estimate. Ranges include both endpoints, so use 11–17 and 18–29 to avoid overlap.
5. Click **Next incomplete** to find a missing type or required answer. **Finish** checks only frames with a box. Optional questions can stay blank. In camera sessions, answers apply to the selected camera’s local track.

Choose **Single choice**, **Multiple choice**, **Yes / No**, **Color**, **Numeric ranges**, **Number** or **Text** for each field. To make a follow-up conditional, choose an earlier single-answer question and a matching value. You can rename fields and options without losing answers. Clear affected answers before removing options or changing a field’s timing or type. Changing a track’s object type asks before clearing its answers and keeps its boxes.

Use [Frameinsight JSON](docs/ANNOTATION_JSON.md#object-types-and-attributes) to share this work with another annotator using 3.12.0 or newer.

### Rename a project or its classes

Open **Project settings** from a project card or the project's video library. In the annotation editor, use the settings icon beside **New video**, or **Edit classes** above the canvas. Change the project name or class names and click **Save changes**. You can also add classes here.

Names update across all videos, saved boxes and future exports in that project; track IDs, coordinates, colors and hidden ranges stay intact. On **Validate & export**, choose **Edit project & classes** to make the same changes. Run validation again after renaming; you do not need to watch the video again just because a name changed. Already downloaded files are not rewritten.

### Delete a class or project

- **Class:** open **Project settings** or **Edit classes**, click the trash icon beside the unwanted class, then **Save changes**. Review the affected box and video counts and choose **Delete classes and save**. This removes that class and its boxes across the project's videos, including its deleted-range recovery history. Other classes remain. Tracks that have no remaining classes are removed. Keep at least one class; add a replacement before deleting the last class.
- **Project:** click the trash icon on its project card, or **Delete project** inside the project's library. Enter the project name and confirm. Its imported videos, annotations, camera sessions and app-owned caches are removed. Original video files outside Frameinsight and previously downloaded exports stay on disk.

These deletions are permanent and cannot be undone with Ctrl+Z. Use **Help → Back up project** first if you may need the work again. Canceling either confirmation leaves the saved project unchanged. Deleting a track or a frame range remains a separate action in the editor.

A settings change resets the current Undo/Redo stacks, while saved edit history remains available through **Restore range**. Saving unchanged settings does not reset them.

## What is included

- Exact source-frame navigation and timestamps, zoom/pan, box movement and resizing.
- Compact icon toolbar for class copying, range deletion/restoration, select/draw/hand, zoom and edit history. Hover hints explain each icon; right-click a box or its class/ID label for the same context menu.
- Large color-coded Present/Hidden frame bar; more room for video without thumbnail clutter.
- One stable object identity with multiple user-defined classes; no fixed Visible/Extended slots in the UI.
- Press **G** before drawing a returning object to preserve its ID and leave the gap empty once.
- Independent interpolation, copying, deletion and recovery for each class. Two replacement boxes refill their deleted section automatically; Shift+K fills a chosen range between existing boxes.
- Editable project and class names, including during final review, with existing annotations updated together.
- Compact searchable track list, hide/focus controls, and automatic background dimming.
- Automatic saving, undo/redo, recovery journals, and native project backups.
- Review in the existing annotation canvas with all tracks, frame stepping, and **0.125× / 0.25× / 0.5× / 1×** playback.
- Structural validation of IDs, references, coordinate data, timestamps, JSON and export counts. It needs no video rendering or source-file hashing. Saved changes require revalidation.
- Separate multi-camera sessions with synchronized playback, shared person IDs, camera focus and annotation-only session export/import.
- Windows and Debian installers with release notes and automatic startup updates.

The app does not recognize objects or guarantee identity correctness. Human review checks placement, identity swaps, missed objects and interpolation. Direction labels, movement prediction and automatic cross-camera identity recognition are not implemented. Cross-camera associations are assigned and reviewed manually. This is a localhost app, without network deployment or multi-user authentication.

<a id="multi-camera-sessions"></a>

## Multiple cameras

Start new annotation work by choosing **Single video** or **Multiple cameras**. Existing videos keep their usual single-video workflow; nothing is converted or linked automatically.

1. Choose **Multiple cameras**, name the session, then select or upload at least two related recordings. Give each camera a distinct name and choose **Create camera session**.
2. Use **Sync cameras** to select matching moments in the recordings, choose **Align matching frames**, and **Save synchronization**. You can also enter timing offsets. One playhead now controls the grid; recordings use their own source timestamps and frame numbers. **No recording** appears before a camera starts or after it ends.
3. Add a person in **People across cameras**. Select that person, activate a camera, and draw/track their appearance with the usual tools. In another camera, select the same person before adding their track. Assign an existing local track using the workspace's person-assignment control or the box context menu. Wrong assignments can be changed or unlinked without changing the boxes.
4. Use **Focus person…** and the per-camera appearance timeline to follow one person. Enlarge a camera when you need more drawing space. Boxes, classes, interpolation and hidden ranges stay independent in each video.
5. Review the synchronized grid, then choose **Export session**. Confirm the visual review, validate the saved data, choose a JSON filename and download. This compact file includes shared identities and timing, with no media or editing history.

Use the **eye** beside a local track to hide its boxes and labels without changing saved annotations or exports. **Show all boxes** restores the active camera’s hidden tracks. The **trash** button deletes that camera’s entire track after confirmation; **Undo delete** or **Ctrl+Z** restores it, including its shared-person link. Tracks in other cameras stay intact.

Playback waits for all visible camera frames to load. On slower computers it may run below the selected speed rather than skip pending previews. If a frame fails to load, choose **Retry frame** in that view.

While the next frame loads, the last complete image and its matching boxes stay visible together. Editing waits for the requested frame to be ready, so corrections cannot land on the wrong frame.

Use the trash icon beside a person in **People across cameras** to remove an accidental shared identity. The confirmation lists its linked tracks and cameras. Those local tracks, their IDs, and all boxes remain saved; only their shared-person assignment is removed. Session **Undo** restores the person and assignments.

To remove an obsolete session, use its trash icon in the project’s **Camera sessions** table and confirm **Delete session**. This removes session membership, synchronization, shared people and assignments. Videos, per-camera tracks and boxes, other sessions and downloaded exports are kept. Session deletion cannot be undone.

Local track numbers remain unique **within a video**. The shared person number is unique **within the session**: Camera 1's Track 1 and Camera 2's Track 4 can both be Person 7. Matching local numbers alone never create a link. A person may be visible in several cameras at once; an uncertain track can remain unassigned.

To reopen a session elsewhere, upload its original videos, open **Multiple cameras → Import a multi-camera annotation JSON**, select the file and explicitly match each camera to its video. Indexed source hashes, dimensions and frame timing must match. Import creates a new session with the exported shared people, assignments and camera timing. **Add to existing annotations** keeps current tracks and adds copies. For a corrected export of already annotated videos, choose **Replace annotations on mapped cameras**, then **Preview replacement**. Check the current/imported track and box counts, confirm the checkbox and import. Only mapped videos are replaced. If those videos belong to other sessions, their old track assignments are removed; those sessions stay available for relinking. A changed project or affected session requires a fresh preview. A failed import keeps the previous work. For full recovery and audit history, use a native project backup after every project video has finished processing.

This release uses manual identity association and a constant time offset per camera. It does not infer matches, calibrate camera clocks, correct clock drift, or copy geometry between viewpoints. See the [multi-camera JSON reference](docs/multicam-json.md) for identity keys, timing and import limits.

## Team annotation tools

- To reclaim disk space, open the project's video table and check **Frame storage**. Select inactive videos and choose **Clear selected frame storage**. This removes only temporary decoded images after checking that the original recording is available and unchanged. Originals, frame numbers, annotations, edit history and IDs stay saved. Reopening rebuilds the exact frames from the original; large recordings may take time. Close the video in other annotation tabs before clearing it.

- Open **Canvas settings** beside the zoom tools (or from right-click). By default, the selected box has a full label and other boxes show compact IDs. Choose full labels, selected-only labels, compact IDs or hidden labels, or turn off first-box confirmation. The selected box’s width × height stays visible at the bottom of the canvas automatically. Labels avoid box interiors when space allows and temporarily disappear during drawing, moving and resizing. Existing label preferences stay in this browser.
- **View by class** uses the project palette consistently across tracks. **View by track** gives each track one color across its classes. Both are display preferences; saved annotation styles and export colors stay unchanged.
- Width × height appears in source pixels while drawing or adjusting, independent of zoom. Right-click an overlap and use **Select overlapping box** to choose the exact track and class.
- Diamonds mark anchor frames for the selected track/class. Use **Previous/Next keyframe** or **[ / ]** to jump between them. Generated boxes have no diamond until corrected. Single-frame copies and imported boxes may also be anchors.
- Press **I** to edit the current track’s ID, class and color. IDs already used by another track in the same video are rejected. **B + drag** replaces the current box; **C** only copies into an empty frame.
- **Import annotations → Frameinsight annotations — JSON** previews a single-video v2/v3 export before adding it. Numeric IDs are retained when free; collisions are explicitly remapped. Original frame dimensions/count and available video hashes must match. Boxes, class styles, anchor provenance and deleted intervals are retained; review/validation and old edit history are not restored. Choose **Add** to keep existing tracks, or **Replace this video’s annotations** to load a revised submission with its original IDs. Replacement previews the affected counts, requires confirmation, leaves other videos intact and can be undone in one action.
- Empty projects remain reusable after video deletion and are clearly labeled.

## Trim sections before annotation

1. From the project/video homepage, choose **Trim sections**, then choose the source video.
2. Play the video and press **C** at each cut point. Playback continues. You can also drag the playhead or step frame by frame before cutting. A cut starts a new section at the current frame.
3. Click a section in the timeline/list and press **Delete** (or **Remove selected section**). Removed sections stay visible in red and can be restored. Use **Ctrl+Z** / **Ctrl+Shift+Z** to undo/redo cuts and removals.
4. Enter a filename and click **Combine & save video**. Play the result, click **Save new video (.mp4)**, then upload it using **New video**.

**Space** plays/pauses; left/right arrows step frames when focus is outside a control. Playback speeds are **0.25×, 0.5×, 1× and 2×**. Shortcuts do not fire while typing. If your browser cannot play the source format, choose **Prepare playback preview**; cuts and the original file are retained. Existing kept sections from 3.7.0 migrate to the new timeline.

Trimming changes duration only: width, height and pixel aspect ratio are preserved, with no cropping, resizing or padding. Selected-frame timing is retained, including variable frame rates; new frame numbers start at 0. The first audio track is retained when present. The output is re-encoded as H.264/AAC, so file size and compression can change. Odd pixel dimensions require H.264 4:4:4, which some browser players cannot preview; the output still retains its dimensions and can be imported into Frameinsight. This tool creates a separate file and never changes saved annotations or the original video. It is not part of the annotation canvas.

## How to use annotation JSON

After **Finish → I reviewed — continue → Run annotation validation**, use **Prepare validated JSON → Download annotations (.json)**. The compact file includes current annotations, source metadata and validation. Editing history is omitted; your local history is unchanged. Use **Back up project** for a compressed ZIP with full history. It embeds **no video, image, crop or thumbnail**. Keep the original video separately; its recorded name and SHA-256 hash identify the matching footage. **Review in editor** shows all saved tracks and classes; display hiding never removes boxes from export.

New exports use `format: "frameinsight.annotations"`, `schema_version: 3`.

| Field | Meaning |
|---|---|
| `annotation_index` | One row per present box, with class, track, frame, coordinates and provenance. |
| `identity_uuid` | Stable internal identity. Use it to group one physical object. |
| `track_id`, `person_id` | The same positive display number; `person_id` remains for compatibility. Numbers are scoped to a video. Use `video_id` and `track_id` together; equal numbers in different videos are not a cross-camera match. |
| `class_key`, `class_name` | The rectangle channel and its training label. Include the class key when grouping independent box tracks. |
| `frame_index`, `timestamp_seconds` | Zero-based decoded source frame and exact source time. |
| `box_xyxy`, `box_xywh` | Original-image pixel coordinates: `[left, top, right, bottom]` and `[left, top, width, height]`. |
| `frame_annotations` | One row per object/frame, with a `boxes` map containing the present class keys. |
| `presence_intervals` | Inclusive per-class runs of `present` / `absent` boxes. Absence does not prove physical occlusion or a verified negative example. |
| `validation` | Revision-bound structural checks, human visual confirmation, and declared annotation coverage. |
| `state` | Current saved entities, allowing editable reimport. |
| `export_profile`, `history_included` | New deliveries use `annotations_only` and `false`. Older exports may include `operations`; historical/deleted boxes are **not current training labels**. |

### Large files and backups

Frameinsight JSON imports accept `.json` and `.json.gz` up to **1 GiB** (compressed input and decoded content). The importer streams older history-heavy files and retains only the current annotation state. No manual editing of the JSON is needed. Single-video imports have no fixed box or entity count cap: files with more than 50,000 boxes are supported. Retained native JSON state is limited to 128 MiB; YOLO/MOT uploads retain their separate 50 MiB limit. Large imports and exact Undo/Redo use a dedicated 256 MiB byte-bounded save (with metadata headroom) and commit atomically. The preview changes nothing until you choose Add or confirm Replace. [Multi-camera session imports](docs/multicam-json.md#validation-and-import) keep large frame ledgers and repeated box listings in temporary disk storage, with a separate 128 MiB budget for editable state and session metadata. Larger session imports save bounded operation batches atomically.

Project backups preserve complete editing history in a compressed ZIP. Their native JSON metadata can be up to 1 GiB uncompressed; keep the original videos separately. Gzip makes a large legacy file easier to transfer but does not change its decoded-content limit.

### Name and download annotation JSON

After validation, choose **Prepare validated JSON**. Edit **JSON filename** above the download button, or leave its default (your video name with `.json`). The extension is added automatically. Click **Download annotations (.json)**. If annotations changed or the export file is missing, the app shows the error and asks you to prepare/validate again.

If Chrome reports **Blocked by your organization**, that is a browser-managed restriction. The application cannot override it; ask the browser/device administrator to review the download policy. No security setting is changed by Frameinsight.

### Read it with Python

This example uses only Python’s standard library. It accepts v2 files as well as the new v3 format.

```python
import json
from collections import defaultdict
from pathlib import Path

annotation = json.loads(Path("annotations.json").read_text(encoding="utf-8"))
if annotation.get("format") != "frameinsight.annotations" or annotation.get("schema_version") not in (2, 3):
    raise ValueError("Unsupported annotation format")

tracks = defaultdict(list)
for row in annotation["annotation_index"]:
    if not row.get("box_xyxy"):
        continue
    channel = row.get("class_key", row.get("geometry_name", row["box_type"]))
    tracks[(row["video_id"], row["identity_uuid"], channel)].append(row)

for (video_id, identity_uuid, channel), rows in tracks.items():
    rows.sort(key=lambda row: row["frame_index"])
    video = annotation["videos"][video_id]
    print(video["name"], identity_uuid, channel, len(rows), "boxes")
    for row in rows:
        print(row["frame_index"], row["timestamp_seconds"],
              row["person_id"], row["class_name"], row["box_xyxy"])
```

For detection training, extract the matching original source frames and convert class labels and coordinates to your trainer’s format. This JSON is not directly a YOLO dataset. Maintain one consistent class mapping across all training videos. For tracking, group by identity and choose the appropriate class; two classes of the same object are not two objects. Use exact source timestamps for motion analysis. Partial annotation is not exhaustive ground truth.

See the [complete JSON reference](docs/ANNOTATION_JSON.md), including legacy compatibility. To reopen editable work on another computer, use **Help → Back up project** and keep the ZIP with the original video; annotation JSON can also be imported onto the matching original video, but does not restore old undo history or validation. Use a project backup for full recovery.

## Run from source

Tested with Python 3.13 and Node.js 20. You need Python with `venv`/pip and Node.js/npm.

```bash
./scripts/setup.sh
./scripts/start.sh
# Open http://127.0.0.1:8765
```

On Linux, `./scripts/start-background.sh` runs a user systemd service; `./scripts/stop.sh` stops it. Data defaults to `.frameinsight/`. `FRAMEINSIGHT_DATA`, `FRAMEINSIGHT_WORKSPACE`, and `FRAMEINSIGHT_MODELS` override paths. Source control excludes footage, databases, local backups, weights and installer binaries. Lossless frame caches can use substantially more disk than the source video.

```bash
.venv/bin/python scripts/make_fixture.py
.venv/bin/python -m pytest tests -q
npm --prefix frontend test
npm --prefix frontend run build
```

Browser tests need an **isolated** server at `127.0.0.1:5173` and Chrome. Set a separate `FRAMEINSIGHT_DATA` directory: tests create synthetic annotation projects.

```bash
FRAMEINSIGHT_TEST_URL=http://127.0.0.1:5173 npm --prefix frontend run test:e2e
```

Build and release instructions are in [Windows packaging](docs/WINDOWS.md), [Debian packaging](docs/LINUX.md) and the [release workflow](.github/workflows/desktop-release.yml). See the [3.10.2 verification record](docs/releases/v3.10.2-acceptance.md) for test coverage and limits.

## Contributing

Please [report bugs](https://github.com/frameinsight/frameinsight-annotator/issues) with the version shown in **Help → About**, your operating system, and steps to reproduce. Use a small synthetic example when possible; do not upload private footage or annotations. See [CONTRIBUTING.md](CONTRIBUTING.md) before a pull request.

If Frameinsight helps your annotation work, a GitHub star helps others find it.

## License

[MIT](LICENSE). Bundled dependencies retain their own licenses; installer notices document them.


### Projects and annotation imports

The home screen groups recordings by project. Videos in a project share a class catalog and its ordering; each video shows only its own tracks. Existing projects and annotations stay available. Deleting the last video leaves an empty project you can reuse.

To import labels:

1. Open the correct project and add the matching original video. Wait for preparation to finish.
2. Click **Import annotations** in the playback controls at the center of the timeline.
3. Select **YOLO detection**, **YOLO with track IDs**, or **MOT 1.1 ground truth**. Upload a ZIP, or a single TXT file.
4. Check the source frame numbering. App frames always start at 0. For MOT, also choose whether coordinates start at 0 or 1.
5. Click **Preview import**, check the box/track counts, frame range, warnings and ID mapping, then **Add annotations**.
6. Play and inspect the imported boxes. Move/resize them normally. **Ctrl+Z** undoes the whole import. **K** can fill missing frames between imported boxes when you want interpolation; import itself preserves unlabeled frames as Hidden.

Supported layouts and limits:

- YOLO labels contain `class_id center_x center_y width height` in normalized image coordinates. The explicit tracked variant adds an integer `track_id` as column six. Confidence scores are not track IDs. Label filenames must end in the source frame number, such as `frame_000000.txt`. ZIP folders such as `labels/train` and `obj_train_data` are supported. Import one video's labels at a time.
- Class names come from `obj.names`, `classes.txt`, or YAML `names`. Without those, YOLO uses the project's class order. You can override names in the dialog, one per line in source class-ID order.
- Ordinary five-column YOLO contains **no identity information**. Each detection becomes a separate track; the importer cannot know which detections belong to the same object. Use tracked YOLO or MOT for existing tracking work.
- MOT accepts `gt/gt.txt` and optional `gt/labels.txt`, or a standalone ground-truth TXT: `frame,id,left,top,width,height,included,class_id,visibility`. Class IDs start at 1; without class names, standard MOT labels are used. Rows with `included=0` are excluded. Scored MOT tracking-result files are not supported as ground truth. Visibility is retained in the observation evidence note.
- YOLO/MOT imports add tracks without replacing or automatically merging existing tracks. Frameinsight JSON additionally offers confirmed, undoable replacement for the selected video. Positive source IDs are preserved when unused in the destination video; IDs colliding in the same video and YOLO ID 0 receive a new positive ID shown in the preview. Separate classes with the same source ID share one track.
- Upload limit: 50 MB; archive text limit: 64 MB; up to 100,000 ZIP entries. There is no fixed box/entity count cap. Large saves use the byte-bounded import path and remain one undoable operation. Oversized, ambiguous or invalid imports fail without changing annotations. Out-of-image boxes require explicit clipping; boxes fully outside the image are rejected.
- Preview checks structure, not visual identity accuracy or whether the selected video matches the labels. Use **Finish** for visual review and final JSON validation before training. Imports remain local; no videos or annotations are sent to a cloud service.

Format references: [CVAT YOLO](https://docs.cvat.ai/docs/dataset_management/formats/format-yolo/), [CVAT Ultralytics YOLO](https://docs.cvat.ai/docs/dataset_management/formats/format-yolo-ultralytics/), [CVAT MOT](https://docs.cvat.ai/docs/dataset_management/formats/format-mot/).

Track numbers are local to each video: separate videos in one project can each start at ID 1. Duplicate numbers within one video are rejected. In exported data, use `video_id` together with `track_id` (or the internal `identity_uuid`); matching numbers across videos do not imply the same object. Existing IDs are not automatically renumbered. To change a saved track number, select the track and press **I**.
