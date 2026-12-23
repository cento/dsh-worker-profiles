# Worker profiles

A global library of worker teams for DeepSeek Harness. Define once which roles
your work needs and which model runs each role; every project then picks the
profile it works with instead of redefining a delegation policy. The agent
delegates to those roles through a single `role_run` tool.

## Installation

### From DSH Desktop (Recommended)

1. Open **DSH Desktop**.
2. Go to **Settings → Plugins** (or **Plugin Market** / **Add plugin**).
3. Search for or enter **`dsh-worker-profiles`**.
4. Click **Install**, then **Enable now** (restart DSH Desktop if prompted).

### Via DSH CLI

Close DSH Desktop first, then run:

```sh
dsh plugin --profile desktop add dsh-worker-profiles
```

*(If you run `dsh web`, use `--profile web` instead of `--profile desktop`.)*

### From GitHub source

```sh
dsh plugin --profile desktop add github:cento/dsh-worker-profiles
```

## What a profile is

A profile groups named roles. Its fields are:

- a **name** and a **description** of the team;
- an **orchestrator**: provider, model and optional reasoning effort, plus
  free-text **orchestrator instructions**;
- **roles**, at most 16 per profile and with unique names.

The orchestrator model is only a suggestion. It is recorded in the profile and
offered to new sessions, but it never forces the model a session runs on.

Each role holds:

- a **name** and a **description** of the tasks it owns;
- **instructions**, delivered to the worker as its system prompt;
- a **model** (provider, model, optional reasoning effort) taken from the routes
  the host authorizes for workers. The role owns this model: the caller cannot
  override it;
- a **context** mode: `fresh` (the default: the worker starts without the
  conversation) or `fork` (the worker starts with the parent's completed
  turns). `fork` needs a host that can hand the child context; where it is not
  available the option is hidden and the worker starts fresh;
- an optional **preset**: the id of an existing DSH agent preset. The preset
  then owns persona and tool composition, and the profile adds neither
  instructions nor tool policy for that role — it only spawns it. A role with a
  preset can only use `fresh` context;
- an optional **output schema**: a JSON Schema describing the object the worker
  must return. Its root must be a JSON object, and its serialized form stays
  under 8192 characters;
- an optional **tool policy** (allowed and denied tools), applied only when the
  role has no preset.

## Where you use it

Two entry points, both in the app shell:

- **Settings → Worker profiles** — the full editor. The page lists the global
  library on the left and the selected profile on the right, with one card per
  role. Edits are global: they change every project that uses the profile.
- **The worker-profile icon in the session header** — a small menu that switches
  the profile for the current session only, including back to the workspace
  default.

## Choosing a profile for a project

Two assignments exist:

- a **workspace default**, inherited by every session opened in that workspace;
- a **session override** for a single session.

Both are set on the Settings page and stored with the profile library. A session
override wins over the workspace default, and a subagent inherits the profile of
the session that spawned it.

## What the agent sees

With a profile active, the roles are exposed through **one** delegation tool,
`role_run`. Its `role` parameter is an enum of the profile's role slugs (built
from the role names), and its description lists what each role owns. Because it
is a single tool, the agent can call `role_run` several times in the same step:
that is the supported fan-out, run in parallel. A worker (a subagent) cannot
delegate at all.

A read-only `worker_profile` tool lets the agent inspect the active team — role
slugs, models, context and whether a role returns structured JSON — and whether
the profile comes from the workspace default or a session override.

A role's model is part of the role: `role_run` gives the caller no way to choose
another one, so a delegation always runs on the model the role declares.

Results depend on the role's output schema:

- a role with an **output schema** answers through a structured-output
  contract, and the caller receives the validated JSON value;
- a role without one answers in prose; that answer is reported back
  asynchronously, as a message from the worker.

The profile also shapes the system prompt:

- a **team section** lists the active profile's roles and asks the agent to
  delegate by role with `role_run`;
- an **orchestrator section** is delivered to root sessions of that profile. It
  carries the orchestrator instructions and mentions the suggested orchestrator
  model; when the session runs on another model, the section says that the
  suggestion does not apply.

## Guard on generic delegation

With a profile active, the generic delegation tools `subagent`, `subagent_fork`
and `delegate_with_policy` are accepted only when they name the same model as
one of the profile's roles; otherwise they are refused with a reason that points
to `role_run`. `workflow` is refused on purpose in that situation: its script
routes cannot be verified, so fan-out means calling `role_run` several times in
one step.

## Creating profiles

In **Settings → Worker profiles**, the toolbar provides two creation flows — both always append alongside existing profiles without removing them:

- **New profile** — opens a choice between **Start from scratch (empty)** and ready-to-use templates (**Classic Developer**, **Code Review**, **Research**, **Writing**), all localized and mapped to your available models.
- **Generate from description** — describe your project goal in plain language, pick a generator model from the host catalog, and the plugin calls the model (`POST /dsh-worker-profiles/generate`) to create a tailored profile with a lightweight orchestrator, specialized roles, JSON output schemas where useful, and validated model routes.

## Editor conveniences

- **Searchable model picker** — menus with more than 8 options include an inline filter box (type `flash`, `pro`, `opus`, or a provider name).
- **Quick effort selector & JSON Schema presets** — pick `default`/`low`/`medium`/`high` reasoning effort and insert **Plan**, **Review**, or **Explore** schemas with one click.
- **Read-only role toggle** — automatically denies write/edit/delete/shell tools for planning and review roles without listing tool names manually.
- **Recent `role_run` history** — collapsible panel in Settings showing the last 50 delegations (time, role, model, duration, status).

## Trying a role

Each role card in Settings has a **Test** (*Prova*) button. It makes one direct model call with the **current draft** instructions and `reasoningEffort` — no tools and no worker, so nothing is written on the task board — validates the answer against the role's `outputSchema` when configured, and shows the answer, the model that answered and the elapsed time.

## Screenshots

### Settings & Profile Templates

![Settings → Worker profiles editor and templates](docs/settings.png)

### Generate Profile from Description

![Generate a worker profile from description](docs/generate.png)

## Localization

Both the Settings UI and the host-side prompts, tool descriptions, and error messages adapt automatically to the host locale (`en` / `it` / `zh`).

## Storage

The library and the assignments live in one JSON file under the DSH home
(`worker-profiles.json`). The file is written atomically, and the previous state
is kept in a `.bak` copy beside it. Its format version is 2; a version 1 file is
migrated when it is loaded. Uninstalling the plugin leaves the file untouched,
so a later reinstall finds the same profiles and assignments; delete the file to
start over.

## Limits

- A profile holds at most 16 roles with unique names, and the library holds at
  most 40 profiles.
- Models are chosen from the catalog the host can reach at that moment; a role
  whose model disappears keeps it and is shown as unavailable.
- `fork` context and agent presets depend on the host: unavailable capabilities
  are hidden instead of failing at delegation time.
- Structured roles need a schema whose root is a JSON object of at most 8192
  serialized characters; longer or non-object schemas are rejected in the
  editor.

## Development & testing

No build step is required. Run the full test suite with:

```sh
npm test
```

Check the published package contents before releasing:

```sh
npm pack --dry-run
```
