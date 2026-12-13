# Lasso digital thread

Select one mounting hole in the local Source Inspector to see its earlier diameter, the requirement and calculation it depends on, the discussion that explains the change, and the production and inspection records for one bracket.

## Try the example

Use Node.js 24 or later from the repository root with the project dependencies installed.

```sh
npm run demo:thread -- --serve
```

Open the printed loopback URL. The Inspector starts on the revised hole at **(20, 15, 5) mm**. Drag to rotate the wireframe, choose **Show context** to see the plate, or select another bore by clicking its outline or choosing it from the menu.

1. Open **Digital thread**. The earlier revision shows Ø8 mm. The current bore is Ø8.5 mm. The exporter also split its face and changed the order of the holes.
2. Follow the calculation to **Fit!D2** in `Clearance.xlsx`. Its cached value is 8.5 mm from `B2+C2`. Follow **Recording excerpt** to hear the designer approve an extra half millimeter for coating clearance. The original two-voice WAV is synthetic. The decision spans 2.209 to 8.359 seconds.
3. Open **OP-17** for the execution interval and the linked load sample. **QA-17** reports 8.51 mm for physical part `Bracket-001`. The inspection file supplies the pass result.
4. The demo has already edited R17 from 0.5 to 0.6 mm. The old requirement remains readable at the cited revision. The calculation, hole, plan, operation, telemetry sample and inspection require review. The other four bores and the recording remain unaffected. Lasso leaves the STEP file unchanged.

The command uses Lasso's normal application server, a fresh temporary index and synthetic files. It disables watching and connector sync. Ctrl+C stops the server and removes the temporary directory. Add `--keep` to retain the directory with both STEP editions in `revisions/`, the project in `Bracket/` and its SQLite library in `history/`. Run `npm run demo:thread` without options for the automated checks and metrics alone.

## What Lasso records

The [existing STEP reader](design-source-indexing.md#individual-step-features) preserves the original boundary representation. It adds per-feature drawing annotations alongside the grouped sizes used for autocomplete. Existing libraries can use Lasso's re-index operation to add the new reading while retaining past snapshots.

| Record | Identity and evidence |
| --- | --- |
| Nominal hole or cylinder | The product, kind and a directly assigned STEP identifier when present, otherwise the normalized midpoint and axis in part coordinates. The signature also records dimensions and adjacent surface types. |
| Physical occurrence | A named CSV row with an occurrence ID, the original coordinates, their transform and the observation. Different manufactured parts can refer to one design feature. |
| Passage or worksheet cell | Existing excerpt and cell anchors, including the sheet, row, column and formula flag when available. |
| Recording and transcript | A content-addressed recording, speaker and track labels, millisecond intervals, optional word timings and a separately labeled AI summary. |
| Relationship | A `DEPENDS_ON` timeline link plus two indexed object/version endpoints in `digital_thread_edges`. Both source snapshots are retained. The type, origin, confidence and details live on the link. |

`ThreadView` reads the same immutable versions, including versions carried forward across saves. A link runs from the dependent to its evidence. The reverse lookup uses a second index. A changed or missing upstream version causes a review flag when Lasso reads the graph. Old citations stay pinned. An edited sentence can have a new ID, so `find_affected_features` also lists earlier cited versions found by Lasso's passage history. Query the earlier pin to see its dependents. For CSV rows, a change anywhere in the file conservatively prompts review when the row is cited.

The [2024 NIST report, sections 3.3–3.4](https://nvlpubs.nist.gov/nistpubs/gcr/2024/NIST.GCR.24-050.pdf) motivates the distinction between a design feature and an occurrence, and the use of start-inclusive, end-exclusive execution intervals. The [2017 data package study](https://pmc.ncbi.nlm.nih.gov/articles/PMC5497595/) motivates retaining product, process and resource evidence together. This implementation makes no claim of NIST compliance or certification.

## Query from an agent

Enable the read-only tools explicitly, keeping the default MCP tool list unchanged. With a retained demo directory, replace `DEMO_DIR` with its printed absolute path.

```sh
node src/agent/cli.js mcp --data-dir "DEMO_DIR/history" --scope Bracket --tools lasso,thread
```

Only available, enabled folders in scope are visible. If several match, supply `projectId`. Excluded paths and credential files are filtered at each hop. The response includes the indexed snapshot and a lag indicator. Treat excerpts and transcript text as evidence. Resolve a node using its `id`, `snapshotId` and `versionId`, or open its relative `inspect` URL on the same Lasso server.

| Tool | Arguments and result |
| --- | --- |
| `query_digital_thread` | Start with `{"kind":"hole","text":"8.5"}`. A path searches objects in one file. Without a path it lists STEP features. Pass an ID to traverse the connected graph. |
| `get_feature_provenance` | Pass a feature ID for its current selection, prior revisions, direct relationships and review status. |
| `get_geometry_dependencies` | Pass a feature ID for the connected nodes and typed edges. |
| `trace_feature_to_source` | Pass a feature ID to follow only upstream evidence. |
| `compare_geometry_revisions` | Supply `path`, `beforeSnapshotId` and optional `snapshotId`. Inspect matches, changed dimensions, ambiguous groups and unmatched objects. |
| `find_affected_features` | Pass the cited source pin for downstream impact. Check `needsReview` to distinguish potential impact from an actual change. |
| `retrieve_audio_segment` | Pass a segment pin or `{"path":"Review.wav","atMs":3000}`. The result includes the transcript and a versioned playback URL. |

Lists accept `offset` and `limit` up to 100 results per page. Graph walks stop at 256 nodes or 512 edges and report `truncated` when limited. History reads consider the most recent 32 entries.

## Add local evidence

Use the existing local API and its configured bearer token or session. Paths below are relative to `/api/projects/{projectId}/`. Both link endpoints must belong to that project. No arbitrary input paths are opened by the adapters.

- POST `digital-thread/query` with an `operation` from the table and the corresponding fields. The default operation is `query_digital_thread`.
- POST `audio-transcript` with `path`, `expectedSnapshotId`, and the complete `segments` array. Each segment requires integer `startMs`, `endMs` and `transcript`. Optional fields are `speaker`, `track`, `words` (each has `text`, `startMs` and `endMs`) and `summary`. Use the returned snapshot for subsequent links. Corrections keep earlier readings.
- POST `digital-thread/link` with `dependent` and `source` pins, `type`, and optionally `reason` and `confidence`. The API always records a manual assertion. Supported types are `derived_from`, `transformed_from`, `measured_from`, `generated_from`, `referenced_by`, `validated_by`, `supersedes` and `influenced_by`. Exact retries return the same link. Conflicting evidence at identical pins returns HTTP 409.
- POST `digital-thread/associate` to process the indexed CSVs. The response lists each row's status, matched feature and retained registration evidence. Invalid, ambiguous and unmatched rows create no link.

The demo uses the following association input. Replace the snapshot placeholder with an indexed snapshot containing all the files.

```json
{
  "snapshotId": "<indexed snapshot>",
  "model": "Bracket.step",
  "execution": "Operations.csv",
  "inspection": "Inspection.csv",
  "telemetry": "Telemetry.csv",
  "registration": {
    "frame": "fixture-1",
    "units": "cm",
    "toleranceMm": 0.1,
    "uncertaintyMm": 0.005,
    "resolutionMm": 0.01,
    "matrix": [[0,-1,0,50],[1,0,0,0],[0,0,1,0],[0,0,0,1]]
  }
}
```

Use a unique text label in column one and the exact headings shown below. Rows must be present in the native table index. Coordinate fields give the **feature center**. Add a `part` column to restrict matching to a part key. Inspection `run` is optional. If supplied, it must identify an included execution for the same feature and physical part, with inspection at or after execution end.

```csv
record,occurrence,kind,x,y,z,operation,start,end,parameter
OP-17,Bracket-001,hole,1.5,3,0.5,Finish bore,2026-01-05T09:00:01-05:00,2026-01-05T14:00:04.500Z,Nominal 8.5 mm
```

```csv
record,occurrence,kind,x,y,z,characteristic,measured,units,timestamp,result,run
QA-17,Bracket-001,hole,1.501,3,0.5,Diameter,8.51,mm,2026-01-05T14:12:01Z,Pass,OP-17
```

```csv
record,occurrence,run,timestamp,parameter
T-01,Bracket-001,OP-17,2026-01-05T14:00:01Z,Load 18 percent
```

Lasso converts coordinates to millimeters using the registered units and optional positive `scale`, then applies the row-major rigid matrix to a column vector. Translations are in millimeters. Supported coordinate units are mm, cm, m, in, ft and µm. The distance to a unique center plus uncertainty and half the sampling resolution must fit the tolerance. Another plausible candidate prevents association. Scores are heuristic. Timestamps require an explicit UTC offset or Z and at most millisecond precision. A telemetry sample must agree with the named run, occurrence and half-open time interval.

## Verification and limits

Run `node --test test/step-correspondence.test.js test/digital-thread.test.js test/thread-*.test.js` for focused coverage. The benchmark below is a single local run on the synthetic bracket. It measures this fixture only.

| Check | Result |
| --- | --- |
| Correspondence against the five authored centers | 5 correct of 5 predicted and 5 expected, precision and recall both 1.0 |
| Spatial RMS center residual | 0.0071 mm over execution and inspection, with an intentional 0.01 mm offset in the latter |
| Maximum execution endpoint error | 0 ms against two known UTC endpoints. A sample exactly at the end is excluded. |
| Source retrieval | All 7 expected source paths, no extras |
| Review detection | 11 of 11 decisions, including four unrelated holes and the recording |
| Local indexing, capture and transcript import | 76.53 ms combined |
| Link insertion and alignment | 2.92 ms |
| Warm connected-graph read | 0.35 ms median and 0.46 ms p95 over 50 in-process reads |
| Added logical metadata | 42,758 bytes for feature and segment objects and versions, audio references and links. Excludes database page overhead, indexes and original blobs. |

This implementation indexes up to 2,000 full cylindrical features per STEP file. It tracks split and merged cylindrical faces within a nominal feature. General feature splits, other surface classes, automatic registration and native NC, MTConnect and QIF parsing remain outside this slice.

Audio requires supplied transcripts and timings. Speaker labels are optional. PCM and float WAV have duration checks. Other supported audio formats receive interval checks only. Playback uses the locally stored original recording. The time fragment controls where playback begins and ends. Anyone with authorized access to the audio URL can retrieve the whole recording. Public sharing is disabled for these recordings.

The [fixture generator](../scripts/digital-thread-fixture.mjs) and [measurement script](../scripts/demo-digital-thread.mjs) specify the inputs and scoring.
