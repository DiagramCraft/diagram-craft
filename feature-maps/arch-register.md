# Arch Register Feature Map

- @id:ar Arch Register provides services to manage architecture entities, projects, documentation, and administrative
  capabilities.

    - @id:ar.access Arch Register provides authenticated, workspace-scoped access to architecture entities, projects,
      documentation, and administrative capabilities.

        - @id:ar.access.login Users can sign in through the configured local authentication flow and maintain an
          authenticated session.

        - @id:ar.access.login-protection Local sign-in is protected by per-account lockout with growing lock
          durations and per-IP limits; platform administrators can unlock accounts and review sign-in security events.

        - @id:ar.access.user-management Platform administrators can create, update, deactivate, reactivate, and
          change passwords for local user accounts when OIDC authentication is not enabled.

        - @id:ar.access.account Users can manage account settings and personal API tokens.

        - @id:ar.access.oidc @status:experimental Deployments can expose OIDC-based authentication flows when
          configured.

        - @id:ar.access.workspaces Users can enter a workspace and work within the workspace’s data, projects,
          permissions, and settings boundary.

        - @id:ar.access.public-catalog Workspace administrators can publish an allow-listed, read-only catalog for
          unauthenticated external readers, including entities, Markdown pages, and API specifications. Each published
          API specification exposes one successfully normalized revision. Administrators can follow the artifact's
          current revision or pin a specific revision and can separately allow readers to download its raw source.
          Administrators can disable the catalog and retain stale selections for cleanup before re-enabling it.
          Readers can browse the catalog in an accessible light or dark presentation and page through entity search
          results, OpenAPI operations, and AsyncAPI messages. Identifiers retired by an @id:ar.collaboration.entity-merge
          redirect to the canonical record when it is published. Both identifiers use the canonical record's publication
          and field selection, and the retired record's override becomes inactive.

        - @id:ar.access.dev-switcher @status:experimental Development-mode deployments can optionally expose a
          user-switcher toolbar that instantly assumes the identity of any user in the database, bypassing login, for
          local testing only.

    - @id:ar.workspace Users can orient themselves in a workspace and administrators can configure its shared operating
      model.

        - @id:ar.workspace.applications A workspace is organized into applications, switchable from a switcher in the
          top bar next to the workspace switcher. "Home" is the always-available core register (overview, content,
          projects, entities, search, my work, and AI); Business Glossary, Strategy & Capability Modelling (@id:
          ar.strategy), Vendor Management (@id:ar.vendor-management), Risk & Compliance (@id:ar.risk-compliance), Data
          Stewardship (@id:ar.data-stewardship), and API & Integration Catalog (@id:ar.api-integration-catalog) are
          separate applications; selecting
          an application scopes the left icon rail to only that application's sections and re-skins the shell with
          its accent colour. An application may own several
          rail sections, each with its own icon, tooltip, route, and optionally its own primary sidebar. An
          application appears in the switcher for every member who has access to it. Workspace administrators
          control application access for ordinary members from the "Applications" group of the "Applications &
          Capabilities" workspace settings screen with an all-members or selected-people-and-teams policy, while the
          "Capabilities" group edits the schema binding of capabilities with non-dashboard consumers (API specification);
          missing policies deny ordinary members by default while global administrators and workspace role managers
          retain access. Applications are workspace data: users with dashboard-management rights (`ws.manage_dashboard`) can create, rename,
          recolour, reorder, and delete them through the API (the built-in applications are seeded into every
          workspace). From the left rail of an application the same users can add dashboards, rename them, change
          their icon and URL key, reorder them, and delete them (rail context menu and "Add dashboard" button). Every shared
          dashboard has a human-readable URL key (a lowercase slug, unique within its application or, for home
          dashboards, within the workspace), generated from the name and editable; application dashboards are
          addressed as `/apps/<application key>/<dashboard key>`, and links using the dashboard id keep working.
          Applications
          themselves are added from the "+" button of the "Applications & Capabilities" workspace settings sidebar, and
          their name, description, accent colour (from the shared colour palette), and deletion live on each
          application's "General" tab next to its "Access" tab. Breadcrumbs are relative to the active application, which the switcher represents.

        - @id:ar.workspace.home Users can use the workspace home to navigate to entities, projects, content, search,
          diagrams, and other primary work areas. The home screen shows a composable dashboard of widgets (stat metrics,
          saved-view embeds, entity tables, entity cards, entity graphs, entity changelogs, document browsers, entity
          browsers, diagram previews, wiki-page embeds, lifecycle and activity-trend charts, stale-entity reports, an
          activity feed, configurable Markdown content, stat tiles that count or sum a field over a query, API & Integration Catalog statistics and list panels, ratio
          bar-lists, count-by-field breakdown bars, month-bucketed date bar charts, upcoming-by-date countdown lists, ranked lists with share bars, a risk matrix, tabs that group other widgets, relation tables with sortable, resizable columns and an optional row detail drawer, specification-operation tables, provider × consumer pair-coverage tables, and assessment lists and counts scoped to chosen entity types)
          laid out on a grid; a fresh workspace shows a sensible default layout. The entity table and entity browser
          widgets both show a list of entities but serve different needs: entity table offers quick, flat schema/owner/
          lifecycle/limit filtering with fixed columns, while entity browser exposes the full entity browser experience
          (arbitrary filter conditions, sort, and table/cards/tree/map views) for users who need finer-grained control.
          Table column headers are clickable to sort by any column, ascending or descending, and an entity browser
          widget can have its own title and a maximum number of rows, or be switched to an interactive mode with a
          search box and pagination (table and cards views). If a configured entity type is unavailable, the widget
          and its configuration preview display a message. The entity type can be selected again in the widget configuration.
          The Add widget dialog groups the catalog into Metrics, Data views, Visualizations, and Content & layout,
          gives each widget a one-line description of what it shows, and has a search box; the wiki editor's `/`
          insert menu groups the wiki-supported blocks and inline items the same way, with the same names and
          descriptions, and can be searched by name, description, or keyword.
          A workspace can have multiple
          named dashboards, listed in order in a "Dashboards" section of the home sidebar and switchable by selecting
          one; the first dashboard in that order is shown at the workspace home, and a workspace always retains at
          least one dashboard. Administrators can create a dashboard from the sidebar (added at the end of the order),
          and rename it, change its URL key, or delete it via its context menu; the selected dashboard is addressed by
          its key in the `?dashboard=` URL parameter. Administrators can also enter edit mode to add,
          remove, resize, and reposition widgets and save the layout (the contents of each tab in a Tabs widget are laid out the same way, in a large editor dialog opened from the widget's configuration); other users see the active dashboard read-only.
          Schema templates can seed a complete default dashboard layout when a workspace adopts the template. The
          optional Information Governance cross-cutting template contributes reusable built-in vocabularies for data
          flow direction, regulatory tags, processing purposes, and residency regions without adding a new semantic
          enum type. It
          also contributes a Retention Policy entity schema (a single Period duration field) and a "Subject to Retention
          Policy" relation schema (an "activated from" date), without adding a bespoke retention data model: any
          governed entity records its retention obligation as an ordinary typed-relation assignment to a policy
          entity.
          What this actually captures: `activated_from` is a single date on the assignment relation, and the
          governed entity it is usually attached to (a Data Entity) is a *category* of data (e.g. "Customer
          Credentials"), not an individual record — there is no per-record creation-date tracking anywhere in this
          model. So the computed expiry status answers "how long has this policy nominally applied to this
          category, relative to its stated duration", not "which individual records are due for disposal" — the
          records within a governed category don't all share one creation date, so a category showing "expired"
          does not mean every (or any particular) record in it is actually due. See
          `ar.risk-compliance.retention` below, which was scoped down to a plain assignments register for exactly
          this reason.
          The same template also contributes a Data Entity schema and an "Information Asset Stewardship" shared
          field group carrying steward and custodian principal-reference fields, a review date, and multi-valued
          regulatory tags, processing purposes, and permitted residency regions, alongside the entity's existing
          owner (reused as the data-owner team) and classification field; the group also carries read-only
          derived Review Status (incomplete / overdue / approaching / current, recomputed daily against the
          current date) and Stewardship Status (complete / incomplete) fields, filterable like any field and
          surfaced through the seeded "Review Overdue", "Review Approaching", and "Missing Stewardship" admin
          views. A governed Data Entity can be linked to a
          retention policy through the same "Subject to Retention Policy" relation as any other entity. The bundled
          demo workspace composes this schema and field group from the same templates, with example Data Entities
          showing the full spread of stewardship completeness (fully staffed and partially staffed) and
          review-date states (approaching and overdue). When Information Governance is composed with any full
          architecture template, the
          templates also provide a "Data Flow" relation (a first-class relation between mapped system schemas recording
          direction, protocol, and the Data Entity/Entities it carries) extended with transfer-specific governance
          metadata under a
          "Data Flow Governance" field group: flow-level classification, multi-valued regulatory tags and processing
          purposes, and single-valued source and destination residency regions, all drawn from the same configurable
          vocabularies as the Data Entity stewardship fields. The Protocol vocabulary is owned by Information
          Governance and retains its built-in values. When the concern is added, administrators map its System
          dependency to one or more schemas in the selected workspace model; an unresolved mapping blocks the operation.
          Whether a flow crosses a residency boundary (source
          and destination regions differ) and whether its destination region is permitted by every carried Data
          Entity's permitted-residency-regions are exposed as ordinary read-only derived Data Flow relation fields
          (`cross_boundary`, `residency_invalid`), computed in the same field group as their source inputs so
          redaction stays consistent, and queryable/filterable through the standard query engine like any other
          field.
          The home sidebar's Data model section groups schema links by schema category.
          Every widget shows a title bar (an icon and a title, separated from the widget's content by a divider). Any
          widget's configuration dialog has an Appearance section to override the title, choose a frame style
          (with header, frame only, or no frame), pick a background color (gray, blue, green, amber, red or purple,
          adapted to light and dark mode), and pick an icon; the catalog's list panels also
          let users choose how many items to show. In
          edit mode, the per-widget edit and remove controls appear within the title bar rather than overlapping the
          content.
          An "Aggregate stat" widget shows the number of entities or relations matching a query written in the
          entity query language, or a percentage of a second "total" query. It can add a subtext (optionally using a
          second query's count) and highlight the value in warning or critical colours beyond configurable
          thresholds, and its link opens the matching records in the catalog. It can also show the sum of a number or
          currency field, a spend-weighted percentage (sum over a query divided by sum over a total query), or the
          number of distinct values of a field. Stats that need logic beyond that (case queues, provider/consumer
          coverage) remain dedicated widgets.
          A "Roll-up table" widget sums a number or currency field over the records of a query into ranked rows, per
          record or grouped by any field (select labels resolved), with optional bars, share-of-total percentage,
          record count and a total row.
          A "Field matrix" widget places the records of a query in a grid of numeric row values against banded
          numeric values (bands carry a label, lower bound, colour tone and an optional emphasis flag), each cell
          listing clickable record chips.
          "Assessment status" and "Assessment progress" widgets summarise assessments that target a chosen entity
          type: a stat tile counting the overdue, in-progress, not-started or complete ones, and a table
          with per-assessment progress, due date and status.
          A "Blast radius" widget can be added to workspace dashboards: users pick an entity in the widget's
          configuration and it shows the same depth- and owner-filterable blast-radius list as the entity detail tab.
          The widget can also be configured with named typed-relation fields (for example Providers and Direct
          consumers) to show one column per field plus a second-order column. A "Case count" widget shows the number
          of open governance cases against a chosen entity type, filtered by case kind and scope, and the "Pair
          coverage", "Top entities" and "Date calendar" widgets can respectively show a compact gap-count tile, rank
          entities by their number of related records, and place governance cases on the calendar by due date.

        - @id:ar.workspace.home.personal-dashboards Any workspace member can optionally create one or more personal
          dashboards for themselves, separate from the shared workspace dashboard (s). Personal dashboards are listed
          in a "My Dashboards" section of the home sidebar, shown only when the user has at least one, and are
          created via the "New personal dashboard" item in the sidebar's "+" menu. Owners can freely rename or
          delete their own personal dashboards, including deleting the last one, and no workspace capability beyond
          membership is required. A personal dashboard is always fully editable by its owner (add, remove, resize,
          and reposition widgets from the same widget catalog as the shared dashboard) — there is no read-only mode.

        - @id:ar.workspace.templates Administrators can create a workspace from no model, one full architecture
          template, or one full template combined with multiple cross-cutting concerns such as Business Glossary,
          Security / Threat Model, Risk & Compliance, and Strategy. Each selected template contributes its entity
          schemas,
          select-option enums, document types and associated templates, saved views scoped to the template's
          schemas, and any authored schema-scoped entity drawer profiles; conflicting later definition names are
          qualified, and concern dashboards are kept separate from
          the full template's Overview dashboard. Template objects include entity schemas, enums, typed relation
          schemas, shared field groups, and composition extensions for definitions that depend on more than one
          selected template. Cross-cutting dependencies are declared explicitly and resolved by an administrator
          during workspace creation; the same mapping flow is used when importing a concern into an existing workspace.
          Each selected template also adds documentation pages to a top-level `data-model/` folder in Content,
          describing the template, its schemas and how their entities relate (for example that a Component belongs
          to a System); they are created with the workspace, are also part of the bootstrapped dataset, and are never
          overwritten once created. The overview page shows a diagram of how the template's schemas relate, and each
          schema page a diagram of the schema and its direct neighbours; containment, references and typed relations
          are drawn with distinct line styles, labelled with their cardinality.

        - @id:ar.workspace.configuration Administrators can configure workspace lifecycle states, assessment types,
          teams, roles, members,
          supported currencies and the workspace's default currency, a preferred date and time display format,
          document types, templates, AI, analytics, audit, and other workspace settings.

            - @id:ar.workspace.configuration.add-member Administrators can add a workspace member from one dialog by
              either picking an existing user or, when they are a platform administrator and local authentication is
              used, creating a new user, in both cases with a chosen role in a single action.

            - @id:ar.workspace.configuration.date-time-format Administrators can choose a workspace-wide date format
              (ISO, month name, or one of two slash/dot day-month orderings) and time format (12-hour or 24-hour) from
              the General settings screen, with a live preview of the current date/time. The preference applies
              consistently across entity drawers, entity fields, tables, dashboards, assessments, and governance
              views; date-only values always render on the same calendar day regardless of the viewer's timezone. New
              workspaces default to ISO dates and 24-hour time.

            - @id:ar.workspace.configuration.conformance Administrators can manage centrally scheduled conformance
              checks in one workspace-level section, including reusable schema validation expressions, cross-cutting
              entity query policies, and optional AI yes/no conformance prompts when workspace AI is enabled. Each
              check can persist evaluation runs, current and historical violations, auditable time-bound exemptions
              that can also be revoked early, and optional governance acknowledgement or resolution cases; violations
              on checks without governance enabled can be acknowledged or resolved directly. Each violation's full
              observed/acknowledged/resolved/exempted/exemption-revoked transition history is viewable. Violation
              lists, evidence, and summary dashboard widgets respect the entity and field-group permissions of the
              viewing member — evidence naming a field the viewer cannot see is withheld entirely rather than only
              its value; schema validation remains available on entity save as a schema-local blocking or warning
              diagnostic.

            - @id:ar.workspace.configuration.query-console Workspace settings administrators can run ad-hoc entity
              query text DSL queries and inspect the returned records as raw JSON for debugging schemas, saved views,
              derived fields, and other query-driven behavior. Parsing, compilation, entity visibility, and field-group
              redaction use the same query and authorization pipeline as the entity browser.

            - @id:ar.workspace.configuration.schema-draft Administrators can switch a workspace's
              schema change mode between direct (edits go live immediately, the default) and draft. In draft mode
              changes to entity schemas, relation schemas, document types, enums, shared field groups and categories
              are staged in one shared workspace draft instead of being saved, and the direct edit routes are
              refused; staging, unstaging and discarding never change live definitions. Concurrent edits to the
              draft are rejected when stale. Pending changes block definition import, and reverting the last change
              allows import again. Administrators set the mode in General workspace settings. The sidebar and editor
              mark staged items, which can be reverted to live individually. Schema settings show the number of
              pending changes. Before publishing, the review screen lists
              each change, the field migrations it needs (with blocked changes and a dialog to make the missing
              decisions), conflicts with saved views, validation rules, derived fields, templates, relation
              endpoints and enum or category references, and the existing entities and relations the draft would
              invalidate, validated in a background job. Reviewing never changes live definitions or data.
              Publishing (requires the publish-breaking-changes permission) applies the whole draft in one
              all-or-nothing step with a required summary: it is refused while blocking conflicts, unresolved
              migration decisions or blocked changes remain, and fails if the draft is stale or a live item
              changed after it was staged. Each publication keeps its author, time, summary and migration
              decisions, and is listed in a publication history on the review screen. Entity types, relation
              types and document types keep per-item version history linked to the publication that produced
              each version, and enums, shared field groups and categories gain their own version history.
              Any earlier version can be rolled back by staging a draft that restores it (recreating the item
              if it was deleted); data migrations are not reversed, and the restore is reviewed and published
              like any other change.

            - @id:ar.workspace.configuration.entity-drawers Administrators can configure a schema-scoped,
              read-only entity drawer with ordered, collapsible sections (an optional `stat-grid` layout alongside
              the default row layout) built from fields, metadata slots, plain relations, a typed-relation-list item
              (a typed relation's related entities shown as chips or rows with configurable relation-attribute
              columns, distinct from a plain relation item which cannot surface data carried on the relation edge
              itself), direct containment-child lists, roll-up and leaf-count aggregates (the same schema-agnostic
              metric engine behind the Strategy subtree roll-ups and other bespoke roll-up hooks it replaces, over
              either the legacy containment subtree or a configured one-hop relation traversal), a static
              placeholder item, a query item evaluating a path expression against the current entity in the text
              query DSL (`specs/QUERY_LANGUAGE.md`) — letting any profile declare relation or subtree traversals as
              chips or a list without app-specific code, authored as free text rather than a query builder — and
              registered semantic content slots. Item and section labels, visibility, and per-item presentation
              (row/mini-panel for fields, relations, and slots) are all configurable; there is no live preview in
              the editor. Without a stored profile, the drawer falls back to
              schema-ordered attributes,
              attribute groups, and metadata; seeded or templated authored profiles retain their richer content.
              Missing or unsupported references — including unresolvable roll-up traversals and unsupported slots —
              fall back safely to that generic drawer, disappearing rather than showing a restricted-field
              placeholder, and every item kind resolves data through the same permission-aware paths as the rest of
              the app, so drawer configuration itself never grants access. Registered content slots
              may be capability-bound or generic; the Entity Change cases, Entity Governance items, and Entity
              Assessments slots are
              associated with the current entity and can therefore be added to any schema's drawer, while remaining
              seeded by default only for Data Entity profiles. Query drawer items are validated with the same query
              parser used at render time before saving; stale query result fields are rejected, and invalid legacy
              items are omitted with diagnostics.

            - @id:ar.workspace.configuration.schemas Administrators can define entity schemas, fields, select options,
              and reusable workspace enums. Enum options have stable values, editable labels and descriptions, an
              optional restricted/sensitive marker, ordering, and a retired state that preserves historical values while
              keeping them out of new record edits. Removing an unused option deletes it; an option still in use is
              automatically retained as retired. Enum names and field references provide context without a hard-coded
              enum category set. When the workspace is in draft mode, schema changes are staged, reviewed, and
              published together (see @id:ar.workspace.configuration.schema-draft).
              reusable shared fieldgroups, relationships, and schema-specific behavior, including currency and duration fields (an amount plus a day, week, month, or year unit,
              shown as e.g. "3 years" and filtered by its length in days) and
              ordered multi-valued scalar fields (text, long text, boolean, date, number, currency, and select) with
              minimum/maximum cardinality,
              date fields that can generate schema-field-scoped approaching and overdue governance reminders,
              which can be routed to a user/team field on the record (e.g. its steward), a specific user or team,
              or the owning team, escalated when overdue, and configured to advance the date field by a fixed
              interval each time the reminder is acknowledged so the review recurs; the bundled Data Entity
              review date is enabled this way out of the box,
              the built-in Vendor/Contract model where Contract records contain exactly one Vendor,
              read-only derived fields calculated using a sandboxed expression over sibling fields and a bounded
              one-hop JSON context — on entity schemas the `entity` root (direct references, containment, and
              typed-relation targets); on relation schemas the `relation` root (the relation's own fields, its
              `_in`/`_out` endpoint entities, and `entityRelation` targets) — with a
              declared text, number, currency, select, boolean, or rating result type, using function/method calls
              and explicit boolean conditions;
              derived expressions can read `<root>.now` (the current date) and use `daysBetween`, and a
              time-dependent derived field can declare an hourly or daily recalculation cadence so a recurring
              scan job keeps its value current as the calendar advances without any record edit,
              configure workspace-scoped integration capabilities from a dedicated integration catalog, with each
              capability
              binding semantic roles to entity schemas or typed relation schemas (document-type-targeted roles are
              reserved for future use) and declaring its available features and required fields; schema-level Bonsai
              validation rules with blocking errors or non-blocking warnings, field-specific messages,
              activation/deactivation, revision through schema versioning, and preview testing against existing
              entities;
              relation types use the same Bonsai rule model over a depth-1 relation context (`relation`, including its
              typed fields and `in`/`out` endpoint projections),
              and externally managed fields (by AI, an integration, or an internal automation) with a refresh mode of
              on-change or scheduled. Derived values are materialized and synchronously recalculated for affected
              entities and relations when inputs, relations, or definitions change (a relation's derived
              values also re-materialize when a connected or carried entity's fields change), and are excluded
              from required-field completeness. Every field (on entity schemas, relation types, shared field groups
              and document types) can carry an optional user-facing description, authored in the schema editors and
              shown as an (i) icon or hint next to the field label on entity detail, drawer, create and edit forms,
              relation views, and table column headers; every field in the built-in templates ships with one, and
              fields without a description render as before. Fields can be organized into named, presentation-only groups (with an
              optional description) that render as labeled sections wherever fields appear as a form or list; this has
              no
              effect on validation, required-ness, or completeness. A group — a schema-local group, or a schema's
              inclusion of a reusable shared fieldgroup — can optionally be assigned one or more teams to scope its
              access: a team's reviewer role (or above) grants view, and editor role (or above) grants edit.
              A schema's "Layout" admin tab lets administrators optionally customize the tab/panel/block composition
              of the entity Details/Edit screen: fields, field groups, fixed metadata (name, slug, description, owner,
              lifecycle, target lifecycle, tags, public ID, namespace), the external links block, and individually
              placeable unbound typed-relation sections can each be arranged into named panels (optionally linked to a
              field group, inheriting its access control) across one or more tabs. A schema without a saved layout
              renders the previous default composition (ungrouped fields, then one section per field group, metadata,
              links, then unbound relations) unchanged; the same layout drives both the Details and Edit screens. Field
              or field-group renames/removals resolved via schema field migrations are applied to the saved layout
              automatically, dropping stale placements without prompting.
              Administrators can similarly define relation types (name, description, "in"/"out" endpoint constraints
              naming the allowed entity schemas at each end, fields, groups, and field-group access control) from a
              dedicated relation-types admin screen alongside entity types, enums, and shared fieldgroups; relation
              types support the same field-group access control, shared-fieldgroup inclusion, field migrations,
              version history, and externally managed fields (by AI, an integration, or an internal automation) with a
              refresh mode of on-change or scheduled, as entity schemas, plus text, long text, boolean, date,
              number, currency, select, entity-relation, and derived field types (no containment fields, and no
              templates or
              approval/deprecation policy).
              The model overview visualizes entity schemas and typed relation schemas as graph nodes, showing generic
              references, relation endpoints, and relation-owned entity links; relation nodes and typed edges link to
              their definitions. Categories are a managed, workspace-scoped list (not free text): administrators add a
              category from the schema settings sidebar's "+" menu, and rename or delete one via a context menu on its
              sidebar header — delete is only available once the category has no entity types, relation types, enums,
              or shared fieldgroups assigned to it. Each of those four kinds is assigned an optional category from a
              dropdown when edited. The schema settings sidebar groups every tab's list (entity types, relation types,
              enums, and shared fieldgroups) by category, with uncategorized items shown in a final Uncategorized group
              that is not itself an editable category.

            - @id:ar.workspace.configuration.document-types Administrators can define document types, templates, fields,
              versions, validation rules, and AI actions for structured content, including marking a field as externally
              managed (by AI, an integration, or an internal automation) with a refresh mode of on-change or scheduled.
              Administrators can edit actions, select their read-only architecture tools, and test an unsaved action
              against an existing document of the same type without persistence. In draft mode, document type changes
              are staged and published like other schema changes (see @id:ar.workspace.configuration.schema-draft).

        - @id:ar.workspace.lifecycle Workspaces can define lifecycle states, designate one as the deprecated state, and
          use them as part of entity and project review workflows.

        - @id:ar.workspace.analytics Administrators can inspect workspace-wide analytics and completeness-oriented
          views.

    - @id:ar.strategy Workspaces include Strategy & Capability Modelling (@id:ar.entities.strategy-model)
      as a seeded workspace application, with a dedicated left rail. The application
      needs no capability binding: it is available to every member with application access, and its dashboards
      reference the Business Capability, Objective, Outcome, Initiative, and Measure schemas by name.

        - @id:ar.strategy.overview The Overview section is the application's landing screen — where the app switcher
          opens. It is a configurable dashboard (seeded as the `strategy-overview` app dashboard, editable like other
          app dashboards) built from generic widgets: "Count by field" breakdowns (capabilities by level, objectives
          by status), application-coverage and orphan-capability stat tiles (capabilities with at least one supporting
          application; capabilities no objective supports), and a table of the capabilities with the largest maturity
          gap.

        - @id:ar.strategy.capability-map The Capability map section is a configurable dashboard (seeded as the
          `strategy-capability-map` app dashboard, editable like other app dashboards) whose widget is an entity
          browser embed in Nested map view (@id:ar.entity-views.map) over the Business Capability containment hierarchy
          (L1 domains → L2 → L3). Its toolbar offers an overlay selector that colours the tiles in severity
          colours — each overlay a capability field rolled up over the subtree and banded into heat colours, listed in
          the widget's Advanced configuration (seeded with maturity, maturity gap, investment and risk) — with a
          legend, and a search box that dims tiles whose capability
          name does not match without removing them. The dashboard's Owner facet dims tiles not owned by the
          selected team the same way. Clicking a domain header drills into that subtree; clicking a tile opens the
          capability's drawer without changing the URL; the drawer's own link-icon action copies a shareable
          `?drawer=<id>` link.

        - @id:ar.strategy.capabilities The Capabilities section is a configurable dashboard (seeded as the
          `strategy-capabilities` app dashboard, editable like other app dashboards) whose widget is an entity
          browser embed in Tree view (@id:ar.entity-views.tree) over the Business Capability containment hierarchy,
          showing level and owner. The dashboard's Owner facet narrows the tree (matching capabilities keep
          their ancestors, shown muted). Rows open the capability's drawer (see below). Subtree roll-up columns
          (maturity bars, gap, investment, risk, supporting-application count) are not yet shown here; the
          table's per-column renderers (@id:ar.entity-views.table.column-rendering) are the building block.

          The configurable entity drawer shows subtree roll-up stats and a leaf count via the generic drawer
          `rollup`/leaf-count item kinds (seeded for the standard maturity, gap, investment, and risk fields by
          default, but configurable per drawer profile like any other item — the same reusable mechanism any schema with a
          containment hierarchy can use), plus capability badges, configured fields, the built-in containment-child
          list, configurable drawer items for linked objectives and initiatives, and a "Realized by" item
          using the generic drawer `query` item kind — a path expression in the text query DSL (see
          `specs/QUERY_LANGUAGE.md`) evaluated against the current entity, letting any drawer profile declare
          recursive-containment or typed-relation traversals without app-specific code. Child selections open a
          nested drawer on top of the current one (the shared workspace drawer stack), and the footer action opens
          the underlying record in Entities. "Realized by" unions applications the capability supports directly with
          ones supported anywhere in its recursive containment subtree, so non-leaf capabilities also surface
          coverage carried by their descendants, shown as a flat list (no per-entity provenance of which descendant
          contributed the link).

        - @id:ar.strategy.heatmaps The Heatmaps section is deprioritized and not currently surfaced in the app rail
          or section nav; its route and placeholder screen are retained. The capability-map overlay control already
          provides configurable heat colouring over any capability field or roll-up.

        - @id:ar.strategy.strategy The Strategy section is a configurable dashboard (seeded as `strategy-strategy`)
          scoped by an Objective picker in the sidebar. The seed shows an entity card for the objective (status,
          target date, owner, description), Outcomes, Initiatives, and Measures lists (generic "Related entities"
          widgets that list entities referencing the picked objective, optionally through an intermediate type;
          Measures show a baseline → current → target progress bar), and a "Capabilities this objective depends on"
          table (a standard entity browser filtered to the capabilities the objective supports, showing name and
          owner). Selecting a row opens the entity drawer. No objective is selected by default.

        - @id:ar.strategy.traceability The Traceability section is a configurable dashboard (seeded as
          `strategy-traceability`) with two tabs. **Trace chain** is a generic "Relationship walker" widget: it lists
          every entity of a configured type (Objective) and walks a chain of relations column by column — seeded as
          Objective → Capability → Application over the Objective Supports Business Capability and Business
          Capability Supports Entity relations — with a path summary of the current selection; viewers can re-pick
          the relation to follow at each column. **No strategy link** is a standard entity browser filtered to the
          capabilities no objective supports, showing level and owner. Selecting an entity opens the entity drawer.
          The walk is local to the widget and not deep-linkable.

    - @id:ar.vendor-management Workspaces include Vendor Management as a seeded workspace application,
      with a dedicated left rail scoped to five sections (Overview, Vendors, Contracts, Spend, Risk). The application
      needs no capability binding: it is available to every member with application access, and its dashboards
      reference the Vendor, Contract, and Technology Release schemas by name.

        - @id:ar.vendor-management.overview The Overview section is the application's landing screen — where the app
          switcher opens. It is a configurable dashboard (seeded as the `vendor-management-overview` app dashboard,
          editable like other app dashboards) built from generic widgets: four stat tiles (contracted spend summed
          across vendors, contracts renewing within 90 days with the $ at stake, vendors at elevated or high risk, and
          the auto-renewing share of contracts), a 12-month renewal bar chart (bars sized by contracted $ value, red
          when a contract is due within 30 days or overdue, with overdue contracts folded into the current month), a
          "Next renewals" countdown list, a "Spend by vendor" ranked list with share bars, a "Vendors above tolerance"
          table, and a "Technology end-of-life exposure" table of technology releases reaching end of life within a
          year. Rows open the standard entity drawer. Compared with the previous bespoke screen, the end-of-life table
          lists releases rather than vendors with affected-application counts, and there is no applications-supplied
          column or dedicated renewal-calendar shortcut.

        - @id:ar.vendor-management.vendors The Vendors section is a configurable dashboard: one entity-browser table of
          Vendor entities (Tier, Category, Relationship Owner, Annual Spend, Risk, Next Renewal) with a sidebar of
          multi-select Tier, Category, and Relationship Owner facets (each showing a count tallied from the first 200
          vendors). Annual Spend (summed across the vendor's own Contracts) and Next Renewal (the earliest upcoming
          `Contract.contract_end`, refreshed daily) are derived fields on the Vendor schema, alongside the derived
          `risk` rating; they are populated for newly created workspaces. Risk is shown as its numeric rating, without
          the band pill. Free-text search and the old spend / risk / renewal sort options are not part of this
          screen. Facet filters previously carried as `tier` / `category`
          / `owner` URL parameters are now `tiers` / `categories` / `relationshipOwners` (comma-joined).
          Selecting a vendor opens the configurable shared vendor drawer (deep-linkable via its own link-icon
          action, see below): its schema profile preserves the Vendor schema's derived `risk` rating (weighted
          across the vendor's security, concentration, financial, and compliance risk fields and lifted by
          criticality), with the existing Low/Moderate/Elevated/High band presentation, attributes, spend (`vmSpend`, summed across the vendor's own
          Contracts via a generic relation roll-up, the vendor's Contracts in a configurable list with annual cost, the Systems its contracts serve ("Applications supplied"), and a
          best-effort technology lifecycle view derived from those Systems' own lifecycle state. These sections
          can be reordered, relabeled, or have their section and provider titles hidden through the workspace
          entity-drawer configuration; the composite risk summary remains a compact mini-panel. Capabilities funded
          is not yet available — no Contract-to-capability link exists yet.

        - @id:ar.vendor-management.contracts The Contracts section is a configurable dashboard with three tabs (List,
          Renewal calendar, Timelines) and a sidebar of multi-select Type and Vendor facets (each showing a count
          tallied from the first 200 contracts). The List tab is an entity-browser table of Contract entities (Vendor,
          Type, Annual cost, Auto-renew, Contract End). The Renewal calendar tab is a generic month/week calendar widget
          (12 months from the current one by default): each contract is placed by the month of its `contract_end`, with
          the month's total annual cost in its header; an overdue contract is folded into the current month, and a
          contract beyond the window or with no end date is excluded and counted in a caption. The Timelines tab is a
          generic date-range timeline widget: a bar from `contract_start` to `contract_end`, a notice marker on
          auto-renewing contracts with a notice period (a Duration field, converted to days), and a today line; contracts missing either date are counted in a
          caption. Both widgets are available to any dashboard (query, date fields, subtitle and value fields are
          configurable). Compared with the previous bespoke screen, free-text search, sort options, the renewal-window
          facet and the `q` / `type` / `vendor` / `renewalWindow` / `view` URL parameters are no longer part of this
          screen (facets are now `contractTypes` / `vendorIds`, comma-joined; the tab is carried in `tab`). Selecting a contract, in either view, opens the configurable contract entity drawer (contract and
          renewal badges, configured terms and cost fields, a link back to the contract's vendor drawer, and the
          `contract.systems-used` content slot). The Vendor link opens a nested Vendor drawer while preserving the
          Contract drawer; Back, Escape, or close returns to the parent, and a direct `drawer=<id>` link opens the
          linked entity as the stack root. Opening the drawer never changes the URL itself; its own link-icon action
          copies a shareable `drawer=<id>` link, mirroring the Vendors section's shared drawer.

        - @id:ar.vendor-management.spend The Spend section is a configurable dashboard: four stat tiles (total
          annualised spend, fixed-term commitment not auto-renewing, the Strategic tier's share of spend, and the number
          of cost centres with vendor spend) above a tabbed roll-up table, By vendor or By cost centre, showing a
          share bar, spend, % of total and (when grouped) vendor count, sorted by spend descending with a total row. A
          sidebar of Cost Centre and Owner facets narrows the tables (the stat tiles stay portfolio-wide). Selecting
          a vendor row opens the shared vendor drawer in place.

        - @id:ar.vendor-management.risk The Risk section is a configurable dashboard: four stat tiles (High risk
          vendors, vendors with Concentration Risk ≥ 4, technology releases ending support within 12 months, and
          releases already past end of life), a criticality × risk-band matrix next to the vendor risk register, and a
          technology end-of-life table listing releases ending support within a year. The Vendor schema's derived
          `risk` field is a weighted average of security/concentration/financial/compliance risk fields (weights
          0.34 / 0.28 / 0.22 / 0.16) on their native 1-5 scale, linearly lifted by criticality (±6% per point off a
          criticality of 3), rounded and clamped to [1, 5], then presented as Low (< 2.0) / Moderate (< 2.7) /
          Elevated (< 3.4) / High. The matrix lists each cell's vendors as clickable name tags that open the vendor
          drawer, and emphasises elevated and high cells for criticality 4 and above. The sidebar's Tier, Category and
          Owner facets narrow the matrix and register; the stat tiles stay portfolio-wide.

    - @id:ar.risk-compliance Workspaces include Risk & Compliance as a seeded workspace application,
      with a dedicated left rail scoped to five sections (Overview, Risks, Controls, Retention, Assessments). The
      application needs no capability binding: it is available to every member with application access, and its
      dashboards (including Retention) reference the Risk, Control, Framework, Compliance Requirement, Data Entity,
      Retention Policy, and retention-assignment schemas by name.

        - @id:ar.risk-compliance.overview The Overview section (the app switcher's landing section) is a
          configurable dashboard (the same seeded, editable app dashboard as the Retention section) summarizing risk
          posture, control coverage and what falls due next. The seeded layout has a three-tile stat strip (risks
          outside appetite, control coverage %, and open risk/control assessments due within 30 days), the 5×5 risk
          matrix the Risks section uses (with its own inherent/residual toggle) beside a table of live risks, a
          ratio bar-list of control effectiveness grouped by `control_type` (standing in for "family", same
          substitution the Controls section makes) beside an "upcoming reviews" list of open risk and control
          assessments (day-count due labels and owning project), and a table of live risks with weak or missing
          control coverage. Selecting a risk from the matrix or a table opens the shared Risk drawer in place. The
          dashboard can be rearranged and its widgets reconfigured like any other app dashboard. The earlier
          retention-completeness tile and retention-gaps panel are no longer on Overview; retention assignments are
          reviewed in the Retention section (`ar.risk-compliance.retention`).

        - @id:ar.risk-compliance.risks The Risks section is a configurable dashboard with a **Register** tab (a
          sortable risk table; sort by clicking column headers) and a **Matrix** tab (5×5 likelihood × impact matrix with
          an inherent/residual axis switch, including closed risks), both narrowed by the sidebar facets for Category,
          Status and Owner. The active tab is kept in the URL (`tab`). The earlier free-text search, sort dropdown,
          "outside appetite" toggle, per-risk sidebar list and `view`/`axis`/`category`/`status`/`owner` URL
          parameters are no longer part of this screen; the register shows the residual score as a number rather than a
          band pill. Selecting a risk opens the shared Risk drawer; legacy `risk-compliance/risks/$riskId`
          links redirect there. The drawer shows likelihood/impact,
          the existing `inherent_risk_score` and
          `residual_risk_score` and `risk_coverage` derived fields (the latter a numeric 0–100 percentage calculated
          from the mitigating-control relations), attributes, the list of mitigating Controls with each relation's
          `coverage` % and `effectiveness`, and the entities the risk affects (via `risk-affects`). The configurable
          Risk drawer
          preserves the template-authored default profile for these metrics, attributes, category/status badges,
          and the residual-risk band; workspace administrators can configure supported fields, sections, order,
          labels, and item placement.

        - @id:ar.risk-compliance.controls The Controls section is a configurable dashboard with Library, Coverage,
          Controls × Risks, and Controls × Data Entities tabs and a facets sidebar (Type, Effectiveness) that narrows
          the Library and matrix tabs; the active tab is kept in the URL. The Library tab is a Control table (Type, Operating
          Effectiveness, Last Verified). The Coverage tab has three stat tiles (Effective, Never tested,
          Uncontrolled risks), a risks table sorted
          weakest-`risk_coverage`-first, and a Data Entity table with Risks (`risk-affects`) and Controls (`control-affects`) counts,
          fewest controls first (available when the `information-governance` template is selected).
          Both matrix tabs colour each filled cell by the Control's operating
          effectiveness, with a legend. Control drawers show the Risks mitigated
          (with the `coverage`/`effectiveness` each provides) and the Data Entities protected.

        - @id:ar.risk-compliance.retention The Retention section is a single register of Assignments ("Subject to Retention Policy" relations),
          with no view toggle. It originally followed the Claude Design reference's `RCRetention` more closely (an
          expiry dashboard with Overdue/Next-30/31-60/61-90/Beyond-90 buckets, a separate Policies list, and a
          Holds/exceptions view), but the expiry framing was deliberately removed: a "Subject to Retention Policy"
          assignment links a policy to a Data Entity *category*, not to an individual record (see
          `ar.workspace.home`'s note on what a retention assignment actually captures), so a computed "expiry
          date" per assignment could only ever say "how long this policy has nominally applied to this category" —
          labelling a category "Overdue" implied per-record actionability the data can't support. What remains
          reports what the data actually says as plain, uncoloured facts: each row is a governed entity, its
          policy, the policy's Period (duration + time unit, read via the capability's `policy`/`assignment` semantic
          field-role mappings — a
          workspace may map "duration" to any `number` field on its Policy schema, not only one literally named
          `duration`), and the assignment's Activated-from date. The section is a configurable dashboard (the
          `risk-compliance-retention` app dashboard: one entity-browser table of governed Data Entities with the
          policy's name, duration and time unit and the assignment's activation date as columns) whose standard dashboard sidebar has a Retention Policy picker narrowing the
          register to one policy's assignments (`policyId` search param). The earlier "Complete" column and
          sidebar "Incomplete" facet were dropped; completeness is still summarised on the Overview.

        - @id:ar.risk-compliance.assessments The Assessments section is a configurable dashboard (seeded as the
          `risk-compliance-assessments` app dashboard, editable like other app dashboards) over the existing,
          generic assessment machinery (the same `Assessment` model used by Projects, and by Strategy/Vendor
          Management's own periodic reviews) — no new case kind — scoped to whichever workspace assessments target
          the Risk and/or Control entity schema (`assessment.scope`). It is built from generic dashboard widgets:
          two "Assessments" lists ("Risk reviews due", "Control tests due") show open, due-dated assessments soonest
          first with a day-count due label, and a tabbed pair of "Assessment progress" tables (Risks / Controls)
          list each assessment's progress, due date and status. Assessments aren't owned by this app — each belongs
          to a Project — so opening a row navigates to the assessment's home project, deep-linked to its
          Assessments tab.

    - @id:ar.data-stewardship Workspaces include Data Stewardship as a seeded workspace application,
      with a dedicated left rail scoped to five sections (My work, Stewardship, Classification, Change cases &
      exceptions, Assessments) — unlike Strategy & Capability Modelling / Vendor Management / Risk & Compliance,
      there is no separate Overview section; My work is both the first rail section and the application's landing
      screen. The application needs no capability binding: its dashboards find the Data Entity schema by name. The Change cases &
      exceptions section reuses the existing `entity.change-case` governance-case kind directly rather than a
      workspace-defined entity schema.
      A time-bound exception/waiver register was considered for this section (#3301) but removed after review —
      there is no exception/waiver concept anywhere in this application. All five sections have shipped their real
      content.

        - @id:ar.data-stewardship.my-work The My work section (the app switcher's landing section) is the review
          queue over the workspace's existing governance-case/reminder machinery — not a new queue model — scoped
          down to cases against Data Entities. The section renders a seeded, user-editable app dashboard (`data-stewardship`,
          full-width, no sidebar) built from generic dashboard widgets configured for Data Entities: a four-tile stat strip (Assigned to me, Past
          due, Cases awaiting a decision, Reviews overdue — substituting the design reference's "Exceptions lapsed or
          expiring" stat, since there is no exception/waiver register in this application), a six-week due-date
          calendar (weekly buckets, an already-overdue item folded into the current week rather than dropped off the
          front, mirroring `ar.vendor-management`'s own monthly renewal calendar's overdue handling) and the queue
          list itself (kind, a derived priority pill, the dataset, and a due-date badge, oldest deadline first). The
          case widgets are configured per widget by scope (Assigned to me / All open items / Past due) and case
          kind rather than through URL filters, and the priority (High/Medium/Low) is derived from a case's due date
          and escalation state — governance cases carry no priority field of their own. There is deliberately no
          Assignee column: the workspace's "list my own assignments" endpoint only resolves an assignment target for
          the current user's own tasks, so it can't be populated for the "All open items"/"Past due" scopes. The queue only
          ever surfaces case kinds that actually exist in this codebase (dataset review-date reminders, entity
          change-case approvals, entity deprecation approvals) — the Claude Design reference's mocked "Access
          request" and "Data-subject request" queue kinds have no backing case-kind model anywhere in the workspace
          and are dropped rather than fabricated; bulk entity-change proposals are dropped too (out of scope for a
          first cut, since joining them to a dataset needs an extra bulk-proposal lookup). Every queue row — review
          reminders included — opens a new governance case drawer, not the shared dataset drawer, since the point of
          a queue row is the case that needs acting on: it shows case identity/dates, the linked dataset (with a
          button through to the shared dataset drawer), and, when the current user holds the open, actionable
          assignment on that case, the same Approve/Acknowledge (and, on entity-change-case/document-status kinds,
          Request changes with a reason) decision actions the workspace-wide governance inbox screen offers, reusing
          that screen's own decide mutation so a decision made here is identical in effect. Whether those actions
          show depends on the same "list my own assignments" endpoint the Assignee-facet gap above already
          documents: opened from "Assigned to me" they're reliably present, but opened from "All open items"/"Past
          due" they only appear if the viewer also happens to hold that case's open assignment; otherwise the drawer
          is a read-only view of the case. Withdraw/Send-reminder aren't offered here (both are initiator-only and
          stay on the workspace-wide governance inbox screen, to avoid showing a button that would fail server-side
          for most viewers of this queue). The shared entity drawer's own "Governance items" section shows the open
          governance cases for the current entity (opening the same case drawer, not a placeholder).

        - @id:ar.data-stewardship.stewardship The Stewardship section is a full-width configurable dashboard (no
          sidebar) with a four-tile stat strip (fully covered %, missing an owner, reviews overdue, missing a
          steward) and a "Gaps to close" panel listing the top datasets with active conformance violations, each
          failing check shown as a chip, opening the shared dataset drawer. "Fully covered" is the share of Data
          Entities whose conformance status is conformant, so it reflects the latest conformance evaluation. The
          gaps are four seeded Data Entity conformance checks (no business owner, no steward, classification not
          confirmed, review not current) that admins can edit in Workspace Settings → Conformance. The
          `ConformanceViolations` dashboard widget (schema, optional check names, row limit) is generic and
          available on any dashboard. The former dataset table, search/sort toolbar and facet sidebar were removed.
          Opening a dataset opens the configurable Data Entity drawer. Its default profile preserves the
          dataset's attributes and stewardship fields and exposes Governance items, Cases, and the generic
          Assessments slot; unsupported placeholder-only Exceptions, Flows, and Systems sections are omitted.

        - @id:ar.data-stewardship.classification The Classification section is a configurable dashboard (seeded as the
          `data-stewardship-classification` app dashboard, editable like other app dashboards) with three tabs
          (selected via the `tab` URL parameter) and a Classification facets sidebar. Every tab opens with three
          `AggregateStat` tiles. Classified data: Restricted datasets, Missing lawful-basis proxy, Total datasets,
          then a generic `EntityBrowserEmbed` table of Data Entities (Classification, Regulatory Tags, Processing
          Purposes, Steward, Owner; sorted by Classification, with the embed's own search and column picker) narrowed
          by the sidebar's Classification facet. Data Entity has no dedicated `personal_data` or `lawful_basis`
          field, so the former derived Personal data column was dropped and Regulatory Tags / Processing Purposes
          stand in as the lawful-basis proxy. Restricted flows: tiles plus a generic "Relation table" widget (any relation type, chosen columns,
          optional query filter) on Data Flow, filtered to sensitive/highly-sensitive classification, with Data
          Entities carried (clickable chips opening the shared dataset drawer), Classification, Protocol and the
          derived Cross-Boundary Transfer field (same-region / cross-boundary / incomplete). Cross-boundary transfers: tiles plus a "Relation table" on Data Flow filtered to
          `cross_boundary = "cross-boundary"` (Classification, source and destination residency regions, Protocol,
          Data Entities carried, Owner). There is no exception/waiver register, so the former "personal data" chip
          and "no transfer safeguard recorded" tag were dropped; the "Unsafeguarded personal-data transfers" tile
          carries the same count as "Carrying personal data" for the same reason. Both flow tabs depend on a Data
          Flow relation schema existing in the workspace (resolved by name) and show a plain "not found" message
          when it is absent. The former "With a coverage gap" / "Holds personal data" sidebar toggles, and the
          "Datasets by classification" breakdown were dropped in the migration.

        - @id:ar.data-stewardship.change-cases The Change cases & exceptions section (despite the name — the
          exceptions/waiver register #3301 considered was removed after review, so this is just "Change cases") is a
          configurable dashboard (seeded as the `data-stewardship-change-cases` app dashboard, editable like other
          app dashboards) around a single generic "Change case table" widget, scoped to `entity.change-case`
          governance cases whose subject is a Data Entity — no new case kind, no new workflow. The table shows Kind,
          Data Entity, Requester (the case's initiating user, resolved against the workspace's member list), Risk (the same derived priority bucket `ar.data-stewardship.my-work`'s
          queue computes — governance cases carry no real risk/severity field), Raised, Due and Status. There is no
          search box; the status filter (All / Open / Completed / Cancelled) is the dashboard's own
          primary sidebar, a "fixed options" sidebar type — a single-select list of configured value/label pairs
          (no counts) whose selection feeds the table's status setting, and which administrators can edit like the
          other dashboard sidebars. Every
          status is shown here (unlike My work's queue, which only surfaces open cases), since this is a register,
          not a personal work queue. Bulk entity-change proposals are out of scope for this first cut, same call
          `ar.data-stewardship.my-work` already made. A row opens the shared governance case drawer that
          `ar.data-stewardship.my-work`'s queue also uses — a viewer who happens to hold an open assignment on that
          case sees the same Approve/Acknowledge/Request-changes actions there as from the workspace-wide governance
          inbox; this section doesn't add a second action surface. The "Change case table" widget is not specific to
          Data Stewardship: the entity type, case kinds, status filter
          and priority mode are config options, so it can be added to any workspace dashboard.

        - @id:ar.data-stewardship.assessments The Assessments section is a configurable dashboard (seeded as the
          `data-stewardship-assessments` app dashboard, editable like other app dashboards) over the existing, generic
          assessment machinery (the same `Assessment`/`AssessmentResponse` model Projects and `ar.risk-compliance`'s
          Assessments dashboard use), scoped to the assessments that target the Data Entity schema. It is built from
          two generic dashboard widgets that take the entity type as a config option: an "Assessment status" stat
          tile (count of assessments that are Overdue, In progress, Not started or Complete, with a subtext
          template) and an "Assessment progress" table — one row per assessment, not per dataset, with name plus
          description, Kind, Project, an aggregate progress bar (in-scope datasets with a complete response), Questions,
          Due and Status, rendered without a widget frame and optionally narrowed to one status. A row click
          navigates to the assessment's owning Project, deep-linked to its Assessments tab. Status is Overdue once the
          assessment is open and past its due date with an incomplete rollup, otherwise Complete/In progress/Not
          started off the same rollup. The per-(assessment, entity) join still backs the shared entity drawer's own
          Assessments section.

    - @id:ar.api-integration-catalog Workspaces include API & Integration Catalog as a seeded workspace
      application, with a dedicated left rail scoped to four sections (Overview, APIs, Integrations, Impact).
      Unlike Data Stewardship, Overview is a separate landing section rather than doubling with the first facet
      section. Overview summarizes API statistics, open change and deprecation cases, most-consumed APIs, and at-risk
      integrations, with links into the APIs and Integrations sections. It is built from generic dashboard widgets. The application is available to every member with application access; the
      `api-specification` capability binding (@id:ar.integrations.api-specification-sync, set up by the workspace
      template) remains what the Entities app's API artifact detail views read. Sync remains a scaffolded placeholder pending its own
      sub-issue of the API & Integration
      Catalog epic; Overview, APIs, Integrations, and Impact have their real content (below). Integration sync
      operations are available under Workspace Settings rather than in this catalog browsing application.

        - @id:ar.api-integration-catalog.overview The Overview section (the app switcher's landing section) summarizes
          API statistics, open change and deprecation cases, most-consumed APIs, and integrations needing attention,
          with links into the APIs and Integrations sections. It is built from generic dashboard widgets (stat, case count, top
          entities, relation table, needs-attention queue) that can also be added to workspace dashboards.
          The section itself is a seeded dashboard built from these widgets; users with dashboard-management permission
          can edit its layout, and it does not appear among the workspace home dashboards.

        - @id:ar.api-integration-catalog.apis The APIs section is a seeded, editable dashboard: a tabs widget with a
          Catalog tab (an entity browser over the workspace's `api` schema — protocols, API version, lifecycle,
          owner, and the names of the entities that provide and consume each API via the `Provides API`/`Consumes
          API` typed relations), an Operations tab, and a Deprecated operations tab (flat, sortable "Specification
          operations" tables listing every operation/message — method, path, API, deprecated flag — read from the
          APIs' primary `api-specification` artifact; there is no sunset-date countdown, no telemetry and no
          operations-count column). The section's primary sidebar offers Protocol, Lifecycle, and Owning team facets
          (each option showing its count, state kept in the URL) that narrow all three tabs. A row click in the
          catalog opens the shared spec drawer (deep-linkable through its link-icon action; an old `/apis/<id>` link still redirects
          to it): attributes, providers/consumers, and the full specification viewer — source/version picker,
          revision status notices, normalized operations/messages list, and a raw-source preview dialog. Clicking an
          operation's API name opens its parent API's drawer (not a per-operation deep link); the name is an explicit
          keyboard-accessible control, so clicking any other cell selects it. Operations tables support resizing
          columns (widths are not persisted) and selecting cell ranges, copied as tab-separated text (method,
          path or channel, API name, deprecated) for pasting into a spreadsheet.

        - @id:ar.api-integration-catalog.integrations The Integrations section is a seeded, editable dashboard with a
          Data flows tab and an API usage tab. Data flows is a relation table over every `Data Flow` typed relation
          (source and destination system, carried Data Entities, protocol, data classification, whether the flow
          crosses a residency boundary, owner), with a sidebar of Protocol, Classification, and Boundary facets
          (counts tallied from the relations themselves, state kept in the URL); a row click opens a generic relation
          drawer with the flow's endpoints (linking to their entity records) and all populated fields, including the
          shared Data Flow governance fields. API usage is a generic "Pair coverage" widget configured for APIs: it
          lists every `Provides API` × `Consumes API` pairing of a registered API with a flag for whether a matching
          Data Flow relation exists (endpoints of a type that can never carry a Data Flow, such as Components, are
          shown as not applicable). There are no
          adapter/health/latency/volume columns, matching the epic's explicit non-goal of not being an API gateway
          or runtime observability tool, and no quick-create action for new relations.

        - @id:ar.workspace-settings.integration-sync Workspace administrators can open Integration sync from the
          Workspace Settings Administration group. It is an operational control center for manually configured and
          workspace-approved integration sources and their idempotent runs. Administrators can configure source
          identity, ownership, type, and status; integrations cannot self-register sources. Paused (and any
          future unapproved) sources are rejected before catalog writes. It shows source ownership/type/status, last
          successful completion,
          complete versus partial coverage, changed and failed counts, safe warnings/failures, and externally managed
          entities, relations, and API artifacts. Successful complete scans can infer missing records from omissions
          within their source and scope while preserving newer sightings. Repeating finalization returns the original
          result without changing run history, record health, or source health. An API specification explicitly
          reported missing in either a complete or partial scan appears under Managed records needing attention and
          retains its last successful revision. Deleting a managed catalog entity marks its
          tracking records as orphaned and shows them under Managed records needing attention. Stale, orphaned, and
          repeatedly failing records remain visible for
          permissioned retry. Orphaned entities and relations can be explicitly relinked through type-specific
          pickers, or an administrator can
          confirm stopping management, which removes integration tracking without deleting the catalog record; all
          reconciliation actions are audited and there is no automatic deletion. In the records-needing-attention
          table, administrators can resize columns to read long external keys and select and copy cell ranges, with
          the full external key copied as text; row actions stay outside the copy range and widths are not persisted.

        - @id:ar.api-integration-catalog.impact The Impact section is a single-API blast-radius inspector: the API is
          picked from the section's own primary sidebar (every `api`-schema entity, with its combined provider/consumer
          relation count), and the whole main content area shows that one API's impact — mirroring the design
          reference's dedicated one-subject layout rather than a browsable list. The "Blast radius" panel itself keeps
          the design's three-column shape (Providers / Direct consumers / Second order), but is computed from the
          generic catalog impact/blast-radius engine (@id:ar.entities.blast-radius) scoped to only the selected API's
          `Provides API`/`Consumes API` typed relations, rather than the design's bespoke "consumer registration" walk
          annotated with contract-test status and traffic-share fields that have no real data source (the same
          exclusion #3316 already applied to the APIs section's telemetry columns) — "second order" here is instead
          every entity the engine reaches two hops out over those same two relation types. A header action opens the
          same shared specification drawer the APIs section uses (@id:ar.api-integration-catalog.apis).

    - @id:ar.entities Users can maintain a structured catalog of architectural entities and their relationships.

        - @id:ar.entities.create-edit Users can create, view, edit, move, organize, and delete entities subject to their
          permissions. From the entities view, creating a new entity preselects the schema of the first filtered entity
          when one is available.

        - @id:ar.entities.hierarchy Users can organize entities into hierarchical scopes and navigate from parents to
          descendants and related records.

        - @id:ar.entities.drawer-first-links Inline entity references across the app — table and list rows, relation
          endpoints, search results, dashboard widgets, the activity feed, the governance inbox, notifications, AI
          assistant responses, and markdown-authored entity links/mentions — open the entity's drawer by default
          instead of navigating to its full overview page. Opening, navigating within, and closing the drawer never
          changes the URL; the drawer's own link-icon action copies a shareable `drawer=<id>` link for when one is
          wanted (@id:ar.workspace.configuration.entity-drawers). Wherever the reference renders as a real link (the
          main entity table's name cell, relation endpoints, markdown mentions), a modifier-click or right-click
          "open in new tab" still opens the full overview page natively. A few surfaces are deliberately exempt and
          always navigate to the full page: the entity's own detail screen managing its own tab/URL state, the
          drawer's own "Open record in Entities" action, the redirect after creating a new entity, returning from an
          entity's diagram to the entity itself, a markdown document's own breadcrumb close action, a graph
          embed's "View full graph" link, an entity-card embed's "View in catalog" action, and a notification that
          deep-links to an entity's Discussions tab (which the drawer has no equivalent surface for).

        - @id:ar.entities.fields Users can view and edit standard and schema-defined fields, including owners,
          lifecycle, links, references, typed relations, currency and duration values, ordered multi-valued scalar values, custom
          values, and principal fields that reference a user or a team (for example, a steward or custodian
          assignment). A schema field marked as externally
          managed (by AI, an integration, or an internal automation) is read-only to users; its current value stays
          visible alongside the latest update's source, timestamp, status, and any explanation or findings. A user
          edit to any other field on the entity marks that entity's external field results outdated. Fields belonging
          to a schema group render under a labeled section in the entity's Properties panel, with ungrouped fields
          shown first, unless the schema defines a custom layout (@id:ar.workspace.configuration.schemas), in which
          case the Details/Edit screen renders that schema's configured tabs and panels instead.
          Entity saves return validation warnings and reject blocking validation rules atomically, including rules that
          evaluate direct dependent entities through the same bounded JSON context.

        - @id:ar.entities.actions-menu Users get one consistent set of entity actions — open, open in new tab, copy
          link, pin or unpin — in the same order wherever an entity appears: the "..." menus of table, cards and tree views
          and the entity detail header, and the right-click menus of the pinned sidebar section, relation columns, graph
          views and the topology tab. Each place layers its own entries on top, such as collections, clone, merge, delete and
          project actions in lists, or exclude, focus and expand in graphs. Pin is offered where the full entity record
          is available.

        - @id:ar.entities.json-view Users can open "View JSON" from an entity's details menu to inspect the
          depth-1 JSON projection used by entity derived fields, including metadata, direct references, and typed
          relation targets.

        - @id:ar.entities.artifacts Workspace administrators can bind typed, functionality-driving artifacts such as API
          specifications or compliance evidence to workspace model objects. Authorized users can upload document-based
          API specifications from
          entity details, register link-only or HTTPS URL sources, manually refresh URL sources, retain immutable
          revisions, inspect asynchronous processing status and safe diagnostics, and retrieve raw content through a
          separate permission. Capability metadata, supported features, and required fields are owned by the integration
          catalog. The catalog
          does not treat arbitrary binary documents as a generic attachment store. OpenAPI 3.0/3.1 and AsyncAPI 2.x/3.0
          documents can be validated and synchronously projected into queryable operations or messages with stable
          identifiers, source pointers, summaries, filters, pagination, and visible partial/unsupported diagnostics;
          external references are preserved without network fetching. Entities whose schema matches the valid workspace
          API binding include a dedicated
          API catalog section for browsing normalized operations or messages, inspecting separately grouped API
          sources and immutable versions, explicitly selecting a source/revision, identifying each source's current
          successful version, inspecting source/revision/status and diagnostics, filtering and paginating results, and
          opening permitted raw or canonical external sources; stale and failed ingestion is explicitly distinguished
          from the last successful revision. Capability configuration is managed only from workspace settings and is
          included in workspace export/import and replication; this supports multi-schema and future relation/document
          bindings without making the contract entity-schema-owned. External
          catalog integrations can atomically attach an API specification
          to an entity using a provider-scoped source key, submit bounded documents, register HTTPS or link-only
          sources, repeat idempotently without duplicate revisions, and preserve the last successful revision when a
          refresh or completed source scan fails.

        - @id:ar.entities.business-glossary Workspaces can use a permission-aware business glossary backed by
          ordinary entity schemas (Term and Term Category, found by the dashboard rather than bound through a capability), surfaced as its own application (@id:ar.workspace.applications) as a configurable
          dashboard: a single full-width term table plus a facets sidebar (category, owner, lifecycle, each
          multi-select with counts) that filters the table live. Administrators can edit the facets sidebar (add, remove, reorder facets) from the dashboard's Edit sidebar dialog. A facets sidebar can be built over an entity schema or over a relation type (e.g. Data Flow), tallying counts from the relations' own select/text fields. The table shows canonical name, synonyms,
          abbreviations, categories, owner, lifecycle, status, and a usage count (entities, typed relations,
          Markdown, projects, and diagrams referencing the term); clicking a row opens the term's entity drawer.
          The table has sortable column headers but no free-text search box or pagination on this screen yet,
          and unused/conflicting/deprecated/ownerless quality reporting is no longer surfaced here. Term drawers use
          the workspace's configurable schema-scoped entity drawer for declarative term fields, metadata, ordering,
          and the generic `entity.usage` slot. Term definitions, aliases, category changes, ownership, lifecycle,
          and status continue to use the existing entity permissions, history, and approval mechanisms; generic
          entity behavior is unchanged.

        - @id:ar.entities.strategy-model Workspaces can optionally enable a strategy model — nested Business
          Capability, Objective, Outcome, Initiative, and Measure entity schemas — bound to the workspace via a
          `strategy-model` capability, surfaced as its own application (@id:ar.strategy) so other features (traceability
          views, roll-ups) can discover it. The Objective Supports Business Capability relation
          connects objectives to the nested capability hierarchy, while Business Capability Supports Entity connects
          capabilities to systems and other architecture entities; Objective Affects Entity remains a wildcard
          relation for architecture impact links. Relation endpoint constraints are authoritative and typed-relation
          fields provide projections on capability and objective schemas, so the hierarchy and strategic links can
          be browsed, edited, and queried. Business Capabilities also carry explicit maturity, maturity target,
          annual investment, and 1–5 risk ratings, plus a derived maturity gap (target minus maturity). They
          additionally carry enterprise-architecture attributes for capability-based planning — capability type (core /
          supporting / generic), value stream, stakeholders, business criticality (1–5), health (RAG),
          strategic importance, investment priority (TIME), target state, last-assessed date, and an external
          reference-model mapping (APQC PCF / BIAN / TM Forum eTOM) with a reference code — organised into
          presentation field groups (Maturity & Performance, Strategic Assessment, Investment & Risk, Lifecycle
          & Review, Reference Models) on the detail screen. Measures carry baseline, current, target, and
          direction values for strategy roll-ups. Which of these attributes each Strategy & Capability Modelling
          surface shows, and how they are aggregated and coloured, is configured on the app's dashboards; the roll-up metrics it lists are computed over each capability's full recursive containment subtree using
          the generic metric roll-up engine (@id:ar.entity-views.map).

        - @id:ar.entities.relations Users can create and inspect relationships between entities and navigate related,
          dependent, and referenced records. Alongside generic reference/containment relations, workspace admins can
          define typed relation schemas with mandatory "in"/"out" endpoints (each constrained to a set of allowed
          entity schemas, or allowing any entity schema, and their own configurable fields, field groups, access
          control, validation rules, and an optional unique ordered endpoint-pair constraint. Typed-relation
          projections can also declare minimum and maximum counts from either endpoint perspective (with `-1`
          retaining unlimited cardinality); these constraints are enforced transactionally for every relation
          write path. Enabling pair uniqueness is blocked when existing duplicate pairs are found and returns a
          structural diagnostic preview, while constraint settings are retained in schema version history and
          workspace export/import;
          relation instances are first-class, independently addressable, audited records rather than entity-data
          values. Saving an entity also validates affected typed relation instances, and relation create/update/delete
          mutations participate in the same atomic blocking-validation behavior. A typed relation
          schema is surfaced on an entity by adding a "typed relation" field to that entity's schema, bound to a
          relation schema and a direction ("in" or "out"); like any other field, it can be placed in a named field
          group and is subject to that group's access control on top of the target relation schema's own field-group
          access control (a user needs edit access under both to change it). The field renders inline among the
          entity's other Properties, listing the relation instances the entity participates in with each row showing
          the connected entity and key field values (subject to field-group redaction) and linking to that entity.
          The built-in Default and Backstage templates provide first-class "Provides API" and "Consumes API"
          relation schemas, allowing Components and Systems to point to APIs while API entities expose inverse
          provider and consumer views; these relations are available to the same graph, topology, search, and
          permission surfaces as other typed relations. Endpoint labels are contextual to the entity at each side,
          so inverse relation views remain understandable without relying on the relation schema name.
          The built-in Risk & Compliance template provides a `Risk Affects` relation from each Risk to any entity
          schema, including Business Capabilities, with an inline `Affects` field on Risk, and a matching
          `Control Protection` relation from each
          Control to any entity schema, with an inline `Protects` field on Control; the bundled demo composes that
          template and seeds example relations. Together these let an information asset (Data Entity) be traced to
          the Risks that affect it and the Controls that protect it — and back — reusing the same typed-relation
          machinery, without a parallel asset model; project and documentation associations are the entity's
          existing generic ones. Target schemas do not need inverse projection fields
          because the relation endpoint definition is sufficient. On the entity Overview page, valid
          unprojected endpoints appear in contextual-label accordions and support the same add, edit, and remove
          lifecycle as projected typed-relation fields.
          While editing the entity, users can add, edit, and remove relation instances directly inline — adding
          picks another entity from schemas the relation type allows and fills in the relation's own fields (subject
          to field-group access control); these changes are saved together with the rest of the entity's edits in one
          atomic update. Each existing instance can also be expanded inline to edit its fields, or opened in a detail
          dialog showing its audit trail of create/update/delete events. Relation instances now retain version
          history on create/update/delete and can be restored to an earlier version, mirroring entity version
          history's redaction and restore semantics (@id:ar.entities.history). The relation drawer lists these
          versions and lets users with edit access restore one after reviewing a field-level diff. Relation instances can also go through
          change-approval: a relation can require approval before edits apply (enabled per relation schema in Workspace settings > Workflows, like entity change approval; same policy-override precedence as
          entities), a single-relation proposal can be submitted, resubmitted, withdrawn, or bypassed (audited, with a reason)
          from the relation edit dialog and relation drawer, which shows the current proposal including its stale
          and changes-requested states, and a project's planned-change case can include relation instances
          alongside entities as members (proposals edit field data while preserving the relation's schema, endpoints,
          and other record metadata).
          Approved and applied relation changes are wired into the same governance engine, timeline markers, and
          workspace landscape-diff as entities. In the web UI, relations are added and edited as members in the Plan
          change dialog (alongside at least one entity), listed with entity members on the project's future-changes
          view, and shown in a Planned changes section of the relation drawer. The
          entity detail screen's Relations tab and Topology view also surface typed relation instances (grouped by
          relation schema in Topology, using the schema's own color), each expandable in place to view field values
          and open the same audit-trail history dialog. Relation instances can additionally be browsed as
          first-class records in their own right: a standalone Relations browser (a table of matching relation
          instances whose columns can be resized; widths are not persisted) lists relation instances via the same structured query engine
          entities use, supporting scalar-field filters on the relation itself, filters on its "in"/"out" endpoint
          entities, and asOf/historical reconstruction. Users can switch the filtered result set between a table
          and a flat Graph view whose nodes are the matching relation endpoints and whose edges are the matching
          relation instances; the Graph view does not perform further traversal. This remains separate from the
          entity-embedded Relations tab above, which is unaffected. Graph edges can be labelled and coloured from
          relation field values, with deterministic palette colours; saved views can persist the relation-rooted
          query, selected display mode, and graph field settings the same way entity views do. A saved view's graph
          configuration can opt into an alternate node style, mirroring how the workspace model-overview graph
          renders relation *schemas* as their own boxes with "in"/"out" fan edges: each matching relation *instance*
          becomes its own node, fan-connected to its endpoint entities and to whatever entities its entityRelation
          fields reference (e.g. a Data Flow relation's carried Data Entities), instead of one direct
          endpoint-to-endpoint edge per relation. An entity the viewer cannot see is omitted from the graph rather
          than rendered blank, in either node style. The Relations browser's filter controls mirror the entity
          browser's: the same progressive builder popover (flat relation-field and In/Out endpoint conditions growing
          in place into Any/All groups and negation) plus a Simple/Advanced toggle whose Advanced side is a text
          field bound to the same relation-rooted query, full-fidelity in both directions. The builder can also
          traverse a relation's own entityRelation fields (relationForward, e.g. a Data Flow's carried Data
          Entities) and the fixed In/Out endpoints past a single hop, chained with further entity-side traversal
          and, going the other way, an entity-rooted relationBackward hop onto a relation - and a Columns section
          adds those traversed values (a relationForward-sourced field included) as table columns, the same way
          the entity browser's does. A query with a scoped "where" filter on one of these relation-context hops,
          or a column reading a value off the relation itself rather than the entity a hop lands on, still opens
          in Advanced mode until those narrower cases get a visual editor.
          A set of built-in, workspace-pinned canonical views cover information-governance analysis:
          restricted-data-flow exposure (flagging either the flow's own classification or a carried Data Entity's
          classification, shown as separate columns so a result can explain which one triggered it), missing or
          incomplete data stewardship, overdue stewardship review, cross-boundary transfers, residency-invalid
          transfers, an information-asset governance map (Data Entities graphed with the Risks that affect them and
          the Controls that protect them), and information assets with no inbound Risk or Control link — all composed
          from the standard relation/entity query engine, saved-view mechanism, and the table/graph views described
          above, with no bespoke computation beyond the Data Flow relation's `cross_boundary` and `residency_invalid`
          derived fields. The Risk & Compliance template additionally ships a `Control Coverage` traceability view
          following each Control out to its mitigated Risks and protected entities.

        - @id:ar.entities.blast-radius On the entity detail screen, users can open a "Blast radius" tab alongside
          Topology and Graph. It runs a bounded, permission-aware traversal outward from the entity across every
          visible reference, containment, and typed relation and shows the result in two columns, Incoming (what
          depends on the entity) and Outgoing (what it depends on), listing each reachable entity with an
          explainable path back to the subject; clicking a result opens that entity's drawer. Users can filter
          results by depth (direct, or an extended two/three-hop traversal) and owner. The same panel is also reachable from a relation instance: a "View
          blast radius" action in the Relations browser's row menu, and a "View blast radius" button in the
          relation detail popover shown by the entity graph and Topology views, both opening it in a dialog scoped
          to that relation's two endpoints. Restricted entities and relations are never disclosed through the
          traversal or its result counts, reusing the same permission-scoping the entity query engine and
          dependents lookups already apply.

        - @id:ar.entities.content Users can attach and manage structured or Markdown-based content associated with an
          entity.

        - @id:ar.entities.history Users can inspect immutable entity versions, compare actual historical state, and
          restore earlier versions where permitted. Field values from access-restricted field groups are scrubbed
          from a version's recorded state for viewers without view access to that group, mirroring the redaction
          applied when viewing the entity directly.

        - @id:ar.entities.baselines Users can create named, durable architecture baselines from an accessible
          workspace, project, saved view, or explicit entity selection. A baseline preserves the reconstructed entity
          and relation state at its effective date, remains available after live records change or are deleted, and
          can be browsed, compared with another baseline or the current scope, and exported as permission-aware JSON.
          Workspace baselines are listed in a Baselines tab alongside the entity browser, project baselines are
          listed in a Baselines tab in the project's secondary sidebar, and selecting one opens its named detail
          view in the relevant entities or project context, with captured records, JSON export, and comparisons
          available there. Creation can capture the current entity filters or saved view through a dialog.
          Baselines expose Active, Stale, and Superseded lifecycle states; superseding is explicit and deletion is
          soft-only. Approval decisions remain represented by linked governance cases rather than by baseline status.

        - @id:ar.entities.bulk-edit Users can select multiple entities and edit supported fields in bulk, including
          replacing, appending, removing, reordering, or clearing ordered multi-valued scalar lists. Entities that
          require an approved change proposal are bundled into a single multi-entity proposal case routed through
          governance instead of being skipped.

        - @id:ar.entities.grid-edit Users can edit many entities with different values at once in a
          spreadsheet-style grid. The entity browser's actions menu offers Edit as grid in the Table view when the browser is filtered to
          one schema, and the relation browser's menu offers it when filtered to one relation schema. Cells are edited
          inline with keyboard navigation and range selection, values can be pasted from Excel or Sheets and
          filled down; the grid edits existing rows only. Reference, select, multi-select, date, number, currency,
          duration, boolean, owner, status and typed-relation cells have dedicated editors. Edits stay staged as
          marked cells with per-cell validation until saved or discarded; a partial save reports each row as saved,
          skipped, conflicting with a newer version, awaiting approval or invalid, and leaves unsaved rows staged.
          Derived, externally managed and access-restricted cells are read-only, rows require edit permission, and
          entities that need approval are submitted together, using a single-entity proposal when only one row needs
          approval. Relation endpoints cannot be changed, and relations that need approval are skipped. Large tables
          render only the visible rows.

        - @id:ar.entities.templates Users can create entities from configured templates and use templates to standardize
          recurring entity structures, including ordered defaults for multi-valued scalar fields.

    - @id:ar.entity-views Users can browse, filter, search, and analyze entity collections through configurable views,
      including free-text search across entity names, slugs, and descriptions. The entity sidebar provides familiar
      facet navigation for selecting multiple schemas, lifecycle states, and owners at once; schema type facets are
      grouped by category, and values within a facet
      are combined as alternatives while different facets narrow the result together; checked rows can be adjusted
      directly, and the All entities row resets the facet selections.

        - @id:ar.entity-views.table Users can inspect entities in a tabular browser with configurable fields, sorting,
          filtering, selection, and bulk actions. Project-only fields such as project role and project status are shown
          when the browser is in project context. Scalar-array filters use any-element matching for positive operators,
          while emptiness checks the list and sorting/chart metrics use its first value. The Name column stays pinned
          while scrolling horizontally.

          - @id:ar.entity-views.table.column-rendering Users can choose how each table column is rendered: plain text
            (default), a color band (select options or number/date ranges mapped to green/amber/red), or a bar
            against a min/max range with the value as label. This applies to schema fields and query-projection
            columns, is set from Manage fields in the entity browser and in entity browser embeds, is saved with saved
            views and embed configs, and seeds can set it by field name. Other views are unaffected.

          Entity lists also expose an aggregate Conformance status field that can be displayed and filtered in
          browser queries and saved views. The status distinguishes conformant, violating, acknowledged, exempt, and
          not-evaluated entities; unresolved filtering matches active or acknowledged violations, and stale evaluation
          coverage is shown separately from the substantive status.

        - @id:ar.entity-views.help Users can click a "?" icon beside the View dropdown to see a short description of how
          the currently selected view works.

        - @id:ar.entity-views.grouped Users can pick a view from a View dropdown grouped under Lists, Charts, Time and
          Relationships headings.

        - @id:ar.entity-views.cards Users can inspect entities as cards for quick scanning of record summaries.

        - @id:ar.entity-views.tree Users can inspect hierarchical entity structure in a tree-oriented view. Branches expand and collapse, the Name column stays pinned, and columns can be resized for the current session; which fields appear is set through the browser's existing field selector.

- @id:ar.entity-views.graph Users can explore the entities matching the current browser filter as highlighted
  roots, together with linked entities traversed up to a configurable number of relationship levels; the
  graph includes typed relationship instances alongside generic reference/containment relations, each
  rendered with its relation schema's color, and clicking a typed relation edge opens a popup with its
  field values, links to both endpoint entities, and access to its audit history.

        - @id:ar.entity-views.topology Users can inspect entity relationships and dependencies in a topology view,
          including a dedicated section grouping typed relation instances by relation schema alongside the
          containment/reference sections; clicking a typed relation opens the same detail popup used in the graph
          view.

        - @id:ar.entity-views.radar Users can compare entities in a radar-oriented view when the required data is
          available.

        - @id:ar.entity-views.timeline Users can inspect date-driven entity history and planned change context in a
          condensed Entity + Project timeline, grouping rows by owner, type, or containment parent, with configurable
          project lanes, milestone guides, autosave snapshot visibility, and continuous Historical, Now, Next, and
          Later horizon bands. Users can open snapshot and project change details with the keyboard or by clicking
          their timeline markers. The Parent + Entity + Project strategic roadmap mode aggregates accessible
          project-linked workspace entities and keeps owners visible. Entities without a date for the mapped fields
          are listed among the dated ones (without a bar) in every grouping, and a toggle next to the date mapping
          hides them.
          When grouped by Project + Entity, a project with both a start and target date set shows a gantt bar spanning
          that range in its group header. Event groupings show loading and failures alongside the events already
          available, and users can retry failed batches.
          The workspace point-in-time date picker shows marker dates and counts for saved versions of visible entities
          and planned or applied changes with a visible entity or relation and access to any linked project. Markers
          too close to separate are grouped, and each date in a group is listed and can be selected. The
          entity browser's Graph view follows the selected date, showing the relationships that existed then;
          relationship details are not available while browsing a date.

        - @id:ar.entity-views.entity-detail Entity detail screens present metadata, project membership, and diagram
          membership in an accordion, with metadata open initially and project/diagram counts visible while their
          sections are collapsed. Valid typed relation schemas without projected fields have their own accordion
          sections, and planned changes are available in a dedicated Planned changes tab in the Planning & review section. A
          Conformance tab shows the entity's own violations (active, acknowledged, exempt) with severity and
          last-seen timestamps, or a conformant/not-yet-evaluated state when none apply, with its tab title counting
          active violations; it is gated by the same permission as the workspace Conformance section and links out
          to it for further investigation.
        - @id:ar.entity-views.conformance-overview A Conformance view type in the entity browser joins conformance
          violations onto the entities matching the current search and filters, one row per violation, with its own
          status, severity, and check filters; selecting a row opens the entity. It can be saved like any other view,
          is gated by the same permission as the workspace Conformance section, and shows the first 200 violations
          of the selected filters. Reviewers can resize columns to read long checks and messages; widths are not
          persisted. The workspace Conformance section remains the place to manage checks, exemptions,
          and runs.

        - @id:ar.entity-views.diff Users can pick a date and view a workspace-wide diff: for a future date, what changes by
          then — entities added, removed, or changed, with all applicable planned changes across projects applied;
          for a past date, what changed since then (compared forward to today),
          scoped to the browser's current search/filter/project-scope selection, with a field-level diff on
          drill-down for changed entities. Planned changes with a target date already in the past but never applied
          are excluded by default (an "include overdue changes" toggle brings them back in). Field values from
          access-restricted field groups are scrubbed from added/removed entities and from changed-entity field
          diffs for viewers without view access to that group; an entity whose only changes are restricted shows an
          undifferentiated "Restricted changes" indicator rather than being silently omitted. Entity browser dashboard
          widgets and wiki embeds set a fixed "Compare against" date in their settings, and the published widget
          compares against it.

        - @id:ar.entity-views.matrix Users can inspect relationship density and coverage in a matrix view, filterable
          by a specific relation field where typed relation instances are included alongside generic
          reference/containment relations and marked with their relation schema's colour/icon in the field picker.
          For entity columns, filled cells can be coloured by a select field of the row entity, the column entity, or
          the typed relation between them (e.g. a mitigation's effectiveness), with a legend of the field's options;
          for a relation field where several relations connect a pair, the weakest value is shown.

        - @id:ar.entity-views.traceability Users can save a generic, path-configured traceability view that follows
          one or more bounded relationship paths from the current entity query, reports architecture and current
          delivery coverage separately, inherits milestone, planned-change, and assessment evidence from aligned
          projects, and identifies accessible entities and projects outside the configured traceability graph. Path
          editors offer arrow-first (`->`/`<-`) controls with each hop's dropdown populated by every schema-compatible
          option for that direction — plain reference/containment fields, typed-relation fields bound to a specific
          projection field, and unbound relation-schema traversals alike — filtered by field-group access, while
          preserving invalid saved paths for repair. Multi-hop paths render one line per matched root-to-leaf path
          (not a flattened, uncorrelated bag of every entity touched at each hop), capped at 3 visible paths per
          cell with a "+N more" expander. Each row also reports a completion roll-up — the share of aligned projects
          with `complete` status — so a root entity (e.g. a strategy Objective reached via its Initiatives) shows
          delivery progress alongside its coverage/gap status, without exposing project detail the viewer can't
          already see.

        - @id:ar.entity-views.path-walker Users can walk a single relationship chain interactively, one column per hop,
          with no path configured up front. Column 0 lists the entities matching the current browser filter; selecting
          an entity reveals a dropdown on the connecting arrow listing every relation traversable from that entity —
          incoming and outgoing typed relations, generic references, and containment, grouped and filtered by
          field-group access. Choosing one populates the next column with the entities it links to; every intermediate
          column preselects its first entity so a chain (e.g. a saved view's remembered hop sequence) reads end-to-end,
          while the final column is left for the user to choose, and an explicit click always overrides. Selecting an
          entity reveals the next arrow, and so on up to six hops. Once a column's outgoing relation is chosen, each of
          its rows shows how many entities it leads to in the next column (a single batched lookup). A breadcrumb
          summarises the current chain, a hop that resolves to nothing shows an explicit "chain breaks here" state, and
          an "Open" action in each entity's hover card navigates to that entity. The walked chain (selected entity per column) is kept in the URL so it is shareable, and saving
          the view remembers the chosen hop sequence so it reopens on the same chain. Coverage, orphan, and delivery
          analysis stay in the traceability view.

        - @id:ar.entity-views.bubble Users can plot entities across configurable dimensions such as X, Y, size, and
          colour in a bubble view, with optional equally split axes and named quadrant labels persisted in saved views
          and wiki embeds.

        - @id:ar.entity-views.heatmap Users can inspect entities in a generic NxN heat-map grid, mapping likelihood
          and impact to any numeric or select field on the selected schema (not tied to a specific template's field
          ids); numeric axes split into a configurable number of equal-width bands while select axes use their
          declared options as bands. Each cell shows the count of matching entities, coloured by grid-position
          severity by default or by an optional averaged numeric field, and clicking a populated cell opens a list of
          its entities to navigate to.

        - @id:ar.entity-views.map Users can inspect containment hierarchies, including the built-in Vendor-to-Contract
          path, as a nested capability map, colouring boxes by a configurable metric rolled up from descendant entities
          (a numeric metric can alternatively be drawn in good/warn/bad severity bands, with a band legend, and its
          gradient can use a blue, green, red, red-amber-green, or grayscale color scheme, optionally reversed)
          (numeric or currency fields, lifecycle state, or assessment fields), using count, leaf-count, sum, average,
          minimum, maximum, best, worst, most-common-option (for select fields and lifecycle states), or percentage aggregation, or no aggregation at all ("None"),
          which colours only the leaf boxes by their own value and leaves parent boxes uncoloured. Leaf-count counts only descendants
          with no containment children of their own — used, for example, by the Strategy & Capability Modelling
          application's capability roll-up (@id:ar.entities.strategy-model). Percentage aggregation shows the share
          of descendants matching a configurable numerator condition against the same field set as the entity
          browser's filters. Currency rollups convert
          amounts to the selected currency or workspace default using the latest
          daily exchange-rate snapshot, and show the conversion currency and rate date. For
          enum-sourced metrics, "worst" ranks options by the admin-configured top-to-bottom order of the enum's
          options. A metric source in an access-restricted field group evaluates as unavailable (no value, distribution,
          or dominant option) for viewers without view access to that group, rather than exposing the underlying data;
          the field picker also excludes such fields when configuring the metric. Each level after the first is
          connected to its parent by an explicit, user-picked hop (the same direction-toggle-plus-grouped-dropdown
          hop editor used by traceability paths), so a level can traverse any reference/containment field, any
          typed-relation field, or any unbound relation schema - not just containment - grouped in the dropdown as
          Containment, Reference, Typed relation, and Relation. Level 1 has no schema of its own and always
          represents every entity currently matching the view's filters, spanning whatever schemas they belong to;
          subsequent levels narrow from there via their configured hop. Typed relation instances such as System
          Contract can still be selected as their own map level (shown as a box for the relation instance itself)
          via the legacy schema-picker mechanism; field-less typed relation schemas are available as explicit
          relation levels this way too, so the selected relation schema (rather than an inferred or merged
          relationship) determines the hop, and self-loop relations may traverse both endpoints - once a relation
          level appears anywhere in a map's configured levels, every level from Level 1 onward reverts to the
          legacy single-schema picker for that map. Users can add an arbitrary number of ordered levels and hide
          any level after the first while retaining its descendants. The metric picker
          automatically uses the final selected level (so Contract exposes Annual Cost and System Contract exposes its
          relation fields). Users can optionally hide boxes with missing metric data; a box with a direct source value
          but no aggregate is colored and annotated from that source value. Clicking any rendered entity box opens
          its entity detail card rather than re-rooting the map.
          Traversal applies the current visibility, permission, project, and filter scope. Map filters select relevant
          branches while ancestors and configured descendants are included as structural context; recursive maps use
          only top-most entities as roots. Repeated terminal sources are deduplicated and collapsed duplicates are
          marked in the map with a count and hover detail.
          A display toggle switches the map between nested boxes and an expandable tree table with one row per
          entity following the same levels, hops and hidden levels; the table shows the chosen display fields and a
          metric column with the same roll-up value (leaves show their own value), tinted with the box color, and
          keeps search and overlay dimming and hide-missing. The mode is saved with the view and in embeds.

        - @id:ar.entity-views.explore Users can inspect entity data in the Relation columns view, a configurable side-by-side exploration view,
          using a per-column menu: each column can filter its outgoing relations (listed as source schema, predicate,
          and target schema; for the filtered entities these are the relations that populate the next column to the
          right), and each non-center column can be filtered to a schema, with the selections constraining subsequent traversal and persisting with the view
          configuration; columns can also be added, hidden, or reset (which clears the filters set from that column
          and the entities excluded from it). Typed relation instances remain included
          alongside generic reference and containment relations by default. Entity cards provide context-menu
          actions to exclude an entity from the exploration or focus the entity filter on that entity.

        - @id:ar.entity-views.saved-configuration Users can configure and reuse entity view fields, filters, sorting,
          display modes, and joined data such as assessment fields. Saved views may also use relationship-aware
          structured queries with projected fields. Schema templates (full or cross-cutting) can seed initial saved
          views into a workspace at creation time, so users see a populated view list for template-provided schemas
          without configuring one themselves. Saved views are shared with everyone who can see the workspace or project;
          admins can pin a view so that only admins can change it, and pinned views are listed separately.

        - @id:ar.entity-views.technology-lifecycle Users can use saved table, radar, and timeline views to review
          technology release lifecycles, radar governance status, and end-of-life planning dates.

    - @id:ar.search Users can discover entities, projects, documents, and other workspace content without navigating
      each hierarchy manually.

        - @id:ar.search.workspace Users can search across the current workspace and navigate to matching records and
          content. Type and overall result counts show full match totals even when displayed result rows are limited.
          Results are grouped as entities, projects, diagrams, wiki pages, and relations (wiki pages are matched on
          title, path, and metadata); projects open in the project drawer and wiki pages open the page itself.

        - @id:ar.search.filters Users can combine search terms and structured filters to narrow results. Entity
          browser views provide a progressive filter builder popover (available alongside the multi-select sidebar
          facets in both modes) plus a Simple/Advanced toggle that switches the adjacent input between a plain
          free-text search box and a single text query parsed against the entity query language. The filter builder
          opens as a flat list of conditions and grows in place into Any/All groups, negation, and relation traversal (a
          per-condition hop chain that ends either on a field of the related record or on a bare "the related record
          exists" check, with an optional per-hop same-instance "where" filter for the record that hop lands on), and
          a Columns section for traversed projection values (a hop chain plus a terminal field or a whole-path
          capture, with an optional column name; each becomes selectable as a table column under Manage fields),
          reading and writing the same structured query as the Advanced text field with no lossy conversion between
          them. The Advanced text field expresses projected columns as a `columns` sub-clause inside a traversal
          segment's `[...]` scope — `technology_releases[eol_date < date("2026-06-30") columns eol_date as "TR EOL"]`,
          or a capture-only bracket for an unfiltered traversal — covering entity- and relation-rooted queries,
          `relationForward` hops, and whole-path (`path`, `includePath` in the IR) captures; each column binds to
          that scope's match witness. Duration fields filter by unit-aware literals in the Advanced text field (`notice_period > 3y`,
          `term < "6 months"`; a bare number is days) and by an amount-and-unit input in the filter builder, and a multi-valued Duration field
          matches when any of its values satisfies the comparison. an empty group is treated as no filter rather than matching nothing, and a blank
          free-text row as no
          filter rather than an error. A free-text clause is normally the dedicated search box, but a "Free text"
          entry in any condition row's field dropdown places one inside the boolean tree for the "text OR a field
          predicate" case the search box (always root-level AND) cannot express. A query that uses relation-rooted
          traversal, a relation-instance projection, or a same-instance scoped filter inside a projection opens with
          the Advanced text field shown until the corresponding visual editors are available. A field in a schema group
          the user cannot view is offered nowhere as a
          filter/sort option and is treated as unrecognized if referenced directly in an Advanced-mode query,
          matching how the field is hidden elsewhere. The builder shows an always-visible, copyable pretty-printed
          query preview, and the Advanced editor supports multiline text, formatting without applying the draft, and
          Ctrl/Cmd+Enter to apply it. Advanced queries can traverse typed relations and filter or
          project their scalar relation fields; entity-valued relation fields are deferred to follow-up issue #2670.
          Query-level columns can preserve correlated path provenance, walk a named containment subtree, and reduce
          matched entity/relation terminals with `count` or `countDistinct`; recursive and aggregate expressions remain
          read-only in Advanced mode.
          A before/after/on date filter (on a scalar entity or relation date field) can be set relative to today
          instead of a fixed date, with an optional day offset, so a saved view re-evaluates against the current
          date each time it runs (e.g. "review date before today" for an overdue view); the filter popover offers a
          toggle between a fixed date and this relative mode.

        - @id:ar.search.navigation Search results provide context and links into the relevant entity, project, document,
          or workspace surface.

        - @id:ar.search.glossary The dedicated glossary surface provides category/owner/lifecycle faceted
          browsing of terms without changing the semantics of generic workspace search.

    - @id:ar.projects Users can organize architecture work into projects containing files, content, diagrams,
      milestones, and assessments.

        - @id:ar.projects.lifecycle Users can create, edit, view, and delete projects and manage their project-level
          metadata, including optional start and target dates shown on the project home screen. Entities can be linked
          to one or more projects, making the project's milestones, assessments, and planned changes available as
          project context for that entity. Within a project's entity list, users can add entities, mark each as done or
          not done for the project, clone an entity into the project as a project-scoped copy, and remove it from the
          project. Historical project views and baselines reflect membership as of the selected date, including
          entities that have since been removed.

        - @id:ar.projects.dashboard The project home screen shows a composable dashboard of widgets scoped to that
          project, built from the same widget catalog as the workspace dashboard (stat metrics, saved-view embeds,
          entity tables, entity cards, entity graphs, entity changelogs, document browsers, entity browsers, diagram
          previews, project wiki-page embeds, configurable Markdown content, assessments, and upcoming milestones — plus
          a
          project-relevant subset of the general catalog; workspace-wide analytics widgets such as lifecycle and
          activity-trend charts, stale-entity reports, the activity feed, and API & Integration Catalog widgets are
          not available at project scope). The
          assessments widget lists up to four assessments filtered by mode and optional assessment type; the
          upcoming-milestones widget
          shows the most recently completed milestone plus up to three upcoming ones. A project has a single
          dashboard (no personal or multiple project dashboards); a fresh project shows a sensible default layout.
          Project editors can enter edit mode to add, remove, resize, and reposition widgets and save the layout;
          other project members see the dashboard read-only. File and diagram browsing for the project remains
          available via the sidebar rather than as a dashboard widget.

        - @id:ar.projects.files Users can organize project files and folders, create content nodes, rename or relocate
          them, and manage supported file content. The content browser can show folders, diagrams, documents, and files as a grid
          or as a table; in the table, folders are listed first, a Folder column appears when items span several folders,
          columns can be resized by dragging header edges (not persisted), and an item opens with the mouse or by
          focusing a row and pressing Enter or Space.

        - @id:ar.projects.markdown Users can create and edit Markdown documents with links, backlinks, attachments,
          metadata, and revision history. Project editors can manage project-specific Markdown templates from the
          project home actions menu. Templates can target a document type or untyped Markdown. Users can link to another
          wiki page from the text (toolbar, `/` menu, or by typing `[[` and picking a page); the link follows the page when it is renamed or moved, shows
          an unavailable state if the page is deleted or unreadable, and the linking page appears in the target's
          Backlinks under "Linked in text".
          Pages have readable URLs based on their path (for example `…/wiki/standards/api-design-guide`); older
          id-based links keep working and redirect to the path URL.
          A wiki page can be marked as its folder's default page (one per folder, in workspace, project and entity
          content); clicking the folder in the content tree then opens that page, and "Show folder contents" on the
          page shows the plain folder listing. Moving the page to another folder clears the mark.
          A wiki page can be presented as a full-screen slide show ("Present"): each top-level heading starts a new
          slide, content before the first heading becomes a title slide, and embedded widgets render as in the page.
          Slides are navigated with the keyboard or on-screen controls, with a slide overview and a deep-linkable
          slide number.
          Pages can embed a Mermaid diagram (`/` menu) written as Mermaid source, rendered inline in the editor,
          preview and presentation. It follows the light or dark theme, and invalid source shows the Mermaid error
          in place of the diagram without affecting the rest of the page.

        - @id:ar.projects.revisions Users can inspect, create, restore, and validate revisions for supported project and
          workspace documents.

        - @id:ar.projects.milestones Users can manage project milestones with target dates and status, and associate
          planned entity changes with milestones.
          A project's Plan section groups its timeline, planned changes, project diff, and milestones as tabs.

        - @id:ar.projects.planned-changes Users can record named, coordinated change cases for one or more entities
          within or outside a project without changing the current live entity state, including planning the
          introduction of new project-scoped entities. A member's recorded base and proposed state scrub field
          values from access-restricted field groups for viewers without view access to that group, with an
          undifferentiated "Restricted changes" indicator shown where redaction would otherwise leave a member's
          diff looking empty. Case details and change case lists are scoped to projects the viewer can access.

            - @id:ar.projects.planned-changes.schedule Users can target a planned entity change to a future date or
              associate it with a project milestone.

            - @id:ar.projects.planned-changes.timeline Users can inspect planned entity changes in project and
              entity-oriented timeline views alongside historical change information, and see the project's own
              start-to-target duration as a bar on the project timeline.

            - @id:ar.projects.planned-changes.apply Users can apply a planned change case atomically, promoting
              all approved member states into the live entities and relations. Members changed since planning are
              flagged for review, with per-field conflict resolution.

            - @id:ar.projects.planned-changes.traversal-diff Users can compare the entities, relations, and routes
              reachable from a selected subject before and after one planned-change case, with traversal limits and
              the caller's existing project and record visibility enforced.

            - @id:ar.projects.planned-changes.project-diff Users can view a Project Diff in the Plan section, a summary of what changes across a
              project's connected entities once all of its planned changes are applied, compared to the current
              live state — entities added, removed, or changed, with a field-level diff on drill-down for changed
              entities. The comparison date is fixed to the latest effective date among the project's planned
              changes, falling back to the project's target date when no planned change has a date. From this view,
              users can compare the project's reconstructed future state with another project's future state against
              the live state, attributing each entity and relation to the project that changes it or flagging a conflict
              when both change the same field differently, with field-level values from the live state and both
              proposals. As with the
              workspace-wide diff, restricted field-group values are scrubbed per viewer, with a "Restricted changes"
              indicator standing in when redaction would otherwise leave a changed entity's diff empty.

        - @id:ar.projects.permissions Project content can be protected through the applicable workspace, project,
          entity, team, and role permissions.

    - @id:ar.assessments Users can collect structured review data for entities within a project.

        - @id:ar.assessments.definitions Users can create and edit assessment definitions with status, scope, filters,
          and required or optional fields, start from built-in assessment templates, or configure a confirm-only mode
          with no fields. Scope filters honor field-group view access: unauthorized restricted fields cannot be used
          when defining a condition, and existing inaccessible conditions are hidden and fail closed for that caller.
          Enum fields can reference reusable workspace enums or define assessment-local option values.
          Rating fields use a 1-5 scale by default but a template or definition can widen it up to 1-10. Read-only
          derived fields can calculate typed values from sibling responses through the `assessment` JSON root and are
          excluded from response
          completeness and status. Editing a definition recalculates derived values only for the current cycle, and
          only when derived fields change; completed cycles keep their recorded values. Fields can be organized into named, presentation-only groups (with an optional
          description) that render as labeled sections in the assessment editor and the per-entity assessment
          accordion; this is purely visual and does not affect the assessment grid/results view, where fields remain
          flat table columns. The built-in "Business fit vs. technical fit" template scores both dimensions on a
          1-10 scale and includes a derived TIME quadrant (Tolerate / Invest / Migrate / Eliminate) field computed
          from the two ratings.

        - @id:ar.assessments.responses Reviewers can fill in assessment responses for in-scope entities from an
          assessment grid or entity detail view, or, for confirm-only assessments, record a single "confirmed
          accurate" action per entity. In the assessment grid, reviewers can resize columns and show, hide, or
          reorder question columns; the Entity column stays pinned, Status and history stay visible, and these
          adjustments are not persisted.

        - @id:ar.assessments.progress Users can inspect assessment completion, status, summary, and aggregate results,
          including a per-team acknowledgement breakdown when the assessment has assigned teams. Scope-derived
          results are evaluated with the caller's field-group access and do not disclose inaccessible conditions.

        - @id:ar.assessments.entity-views Users can join assessment data to entity views and use the assessment fields
          for filtering, sorting, and analysis.

        - @id:ar.assessments.export Users can export assessment results to CSV. Exports do not include rows or
          statuses derived from scope conditions the caller cannot view.

        - @id:ar.assessments.team-assignment Users can assign one or more teams to an assessment, with an optional
          due date, before opening it. Opening the assessment surfaces an acknowledgement task per assigned team in
          the governance inbox; closing the assessment resolves those tasks. Assigned teams and the due date are
          fixed while the assessment is open and can only be changed by returning it to draft.

        - @id:ar.assessments.recurrence.resume When an open recurring assessment's scheduled reopening was
          cancelled or failed after exhausting its retries, the assessment screen shows a warning that recurrence has
          stalled, and project editors can resume it with one click. Resuming schedules a single successor
          (an overdue reopening runs immediately) and repeated attempts do not create duplicates.

        - @id:ar.assessments.recurrence Users can configure an assessment to recur weekly or monthly (with a
          configurable interval, so quarterly or annual cadences are just a monthly interval of 3 or 12) and set a
          response window in days. The configured interval schedules each new response cycle, and the response window
          sets that cycle's due date, including the first cycle when no explicit due date is set. Changing the
          recurrence of an open assessment immediately reschedules or cancels its next reopening. The window must be
          a whole number of days and cannot be longer than the interval. Prior responses are preserved but no longer count toward completion, so teams
          re-attest each cycle rather than seeing stale "complete" state, and the assigned teams' governance inbox
          acknowledgement task is recreated for the new cycle. The assessment card shows the current cycle number
          and when it next reopens. Responses saved from a view still showing a previous cycle are rejected instead of
          landing in the new cycle, and open views refresh to the current cycle. The assessment screen defaults to the
          current cycle and lets reviewers select an earlier cycle to inspect its responses, summary, and per-response
          history read-only, and to export that cycle to CSV, subject to the same access checks as the current cycle.
          An earlier cycle is shown and exported with the fields, entities, and completion rules it was answered
          under, so later scope or field changes do not hide recorded answers or change its completion state; cycles
          that predate this recording use the current definition but still show every recorded answer.

    - @id:ar.content Users can maintain Markdown, diagram, and document content at workspace, project, and entity
      scopes.

        - @id:ar.content.workspace-documents Users can create, edit, organize, link, and revise shared workspace
          documents.

        - @id:ar.content.markdown-save Users can keep editing existing Markdown pages during a save. Later edits
          remain unsaved, and Save & Close keeps the editor open while those edits are pending.
          If a save or document type change fails, the editor shows the error by the save controls and keeps the
          unsaved edits available for retry. If someone else saves first, the editor lets users compare the draft's
          text, properties, and document type with the latest saved version before saving again.

        - @id:ar.content.document-browser Users can embed a document browser widget at workspace, project, or entity
          scope that lists documents with their configured metadata columns in the query's sort order. Readers can
          resize columns by dragging header edges (not persisted) and open a document with the mouse or by focusing a
          row and pressing Enter or Space.

        - @id:ar.content.entity-content Users can maintain content attached to individual entities and navigate between
          entities and their content.

        - @id:ar.content.versioning Users can inspect content history, compare revisions, and restore earlier versions
          of supported content.

        - @id:ar.content.diagrams Users can associate Diagram Craft diagrams with architectural entities and projects.

        - @id:ar.content.glossary-links Glossary term usage and backlinks are collected through the generic entity
          usage API and include only explicit, permission-visible links from Markdown metadata, project associations,
          and diagram entity references.

            - @id:ar.content.diagrams.entity-graphs Users can generate or inspect diagrams derived from entity
              relationships and graph data.

            - @id:ar.content.diagrams.editing Users can open associated diagrams in the Diagram Craft editing experience
              where the integration is configured. Live collaboration on workspace and entity diagrams requires
              content edit permission to make changes. Users with view-only access can receive live updates, and
              mounted diagrams are read-only for all collaborators. The server saves received edits when the last
              collaborator disconnects. Entity data and field values exposed through this
              integration are scrubbed of access-restricted field groups per viewer, mirroring the redaction applied
              when viewing the entity directly; typed relation fields expose the connected endpoint entity IDs while
              relation-instance attributes remain private to Arch Register.

            - @id:ar.content.diagrams.preview Users can view generated or stored diagram previews and associated diagram
              metadata.

        - @id:ar.content.attachments Users can add and manage supported attachments associated with Markdown and
          document content. Opening an embedded diagram from a wiki page with unsaved edits asks users to cancel or
          discard changes to the page’s text and properties. If diagram cleanup fails while discarding Markdown edits,
          the dialog reports the error and lets users retry the remaining cleanup. If someone saves a newer diagram
          revision while the discard dialog is open, the dialog identifies the conflict and lets users finish closing
          with the newer revision preserved.
          Embedded diagrams can still be edited if the browser cannot store a rollback snapshot. The discard dialog
          indicates which edits will be kept for that reason.

        - @id:ar.content.inline-comments Users can discuss supported wiki or document content through inline comments
          and discussion threads.

        - @id:ar.content.external-sources @status:experimental Deployments can mount or synchronize external content
          sources, including Git-backed content, when configured.

    - @id:ar.collaboration Users can collaborate around architectural records, projects, documents, and review activity.

        - @id:ar.collaboration.discussions Users can create and participate in discussion threads associated with
          supported records and content.

        - @id:ar.collaboration.watches Users can watch entities and receive notifications when relevant changes occur.

        - @id:ar.collaboration.notifications Users can inspect a single consolidated in-app notification feed covering
          entity-watch changes, comment activity, and governance action items, see an unread count badge, navigate to
          the related resource, and clear or mark notifications read. A governance action-item notification is cleared
          automatically once its underlying task is resolved, superseded, or cancelled, without requiring the user to
          open the notification.

            - @id:ar.collaboration.notifications.comment-activity Users receive in-app notifications when someone
              comments on an entity or content they own, or replies to their comment, subject to current access and
              excluding the person who posted the comment.

            - @id:ar.collaboration.notifications.delivery-preferences Users can choose, per notification type and per
              delivery channel, whether they receive that notification. In-app delivery is on by default for normal
              notification types and off by default for reminder types; email is available when configured by the
              deployment, while Slack and SMS are not yet deliverable. Preferences are scoped per user per workspace and
              only affect future notifications, not existing Inbox items.

        - @id:ar.collaboration.governance-inbox Users can find open governance tasks, review completed task history,
          filter work by task and due-date attributes, navigate to governed cases, and see sidebar counts that match
          the default needs-attention and open-task lists.

            - @id:ar.collaboration.governance-inbox.my-submissions Users can review governance work they have submitted,
              see what or who is currently blocking it, and withdraw an open submission where permitted. The sidebar
              count includes open requests and requests awaiting changes, except proposals withdrawn in the entity
              change workflow. For an open
              case with outstanding assignments, the initiator can also send an out-of-band reminder to the remaining
              assignees on demand, rate-limited to prevent spamming them.

            - @id:ar.collaboration.governance-inbox.scheduled-reminders For governance case kinds with a due date
              (entity change proposals, entity deprecations, relation change proposals, document status approvals,
              assessment responses), still-open assignees automatically
              receive reminders as the deadline approaches and again once it has passed, on a per-case-kind cadence.
              Reminders respect each user's notification delivery preferences and are not re-sent once a given
              reminder has already fired for a case. The inbox highlights an overdue deadline.

                - @id:ar.collaboration.governance-inbox.scheduled-reminders.workspace-config Workspace administrators
                  can configure all supported governance workflows from the central Workflows settings screen. Each
                  saved configuration can enable or disable reminders and define the approaching/overdue cadence for a
                  workspace-wide or supported case-subkind scope. Each configuration has an administrator-defined short
                  name and optional description, which are shown in the configuration list.

                - @id:ar.collaboration.governance-inbox.scheduled-reminders.workspace-config.multi-scope A
                  configuration for entity change, entity deprecation, or relation change workflows can be attached
                  to several entity schemas or relation schemas at once and edited in one place, instead of being
                  duplicated per schema. The Workflows list shows every attached schema. A schema or relation schema
                  can belong to only one configuration per workflow kind; saving an overlapping scope is rejected
                  with the conflicting schemas named. Removing a schema from the scope, or deleting it, falls back to
                  the workspace-wide configuration or default, and a configuration left without any schema is deleted.
                  Workspace export and import carries shared configurations with their schema scope remapped.

            - @id:ar.collaboration.governance-inbox.escalation For governance case kinds that support escalation (entity
              changes, entity deprecations, and document status approvals), a case left open past a
              configured number of days overdue is automatically escalated once. Each case kind resolves its own
              configured strategy first, then notifies all valid fallback users and teams; workspace administrators are
              the final fallback. Escalation is recorded in the case's activity history with the resolved targets, and
              the inbox marks an escalated case with a distinct badge. Workspace administrators can turn escalation on
              or off and configure its strategy, overdue threshold, and fallback targets alongside reminder
              configuration in
              @id:ar.collaboration.governance-inbox.scheduled-reminders.workspace-config.

            - @id:ar.collaboration.governance-inbox.initiation-fields Workspace administrators can configure ordered,
              typed initiation fields for supported non-assessment workflows. Initiators provide required values when
              a workflow starts, and the captured field definitions and values remain visible in the governance APIs,
              webhooks, inbox, notifications, and escalation messages.

        - @id:ar.collaboration.entity-change-approval Workspace administrators can require approval for entity change
          cases, while authorized users can submit immutable coordinated revisions with an optional due date, review
          before/after diffs across all affected entities, resubmit after requested changes, and record an audited
          approval bypass. This covers both a single entity's propose-a-change flow and a bulk-edit-originated
          proposal bundling several entities into one case, the latter routed through governance without a resubmit
          path. Approvals use the entity-owner-admin strategy, configurable quorum, fallback users/teams, and the
          workspace-admin final fallback. Field values from access-restricted field groups are scrubbed from a
          proposal's base/proposed state
          and diffs for viewers without view access to that group, mirroring the redaction applied when viewing the
          entity directly.

        - @id:ar.collaboration.entity-deprecation Workspace administrators can require deprecation proposals for
          entities on schemas that opt in, while authorized users can propose a deprecation with a target date, reason,
          successor entity, and related project, route it through approval, notify affected owner teams for
          acknowledgement, postpone or finalize on schedule, and cancel an in-flight deprecation; finalizing moves the
          entity to the workspace's designated deprecated lifecycle state.

        - @id:ar.collaboration.entity-merge Workspace administrators with merge permission can merge a duplicate
          entity into a canonical one from a "Merge…" action on the entity detail page or an entity browser row
          menu, via a four-step wizard: pick a same-schema target entity, review every field,
          relation, and side-table conflict plus repointed dependents and any blockers, type the source entity's name
          to confirm, then view the merged result. Field-group-restricted conflicts are shown read-only with an
          explanation rather than left for the user to resolve, and acknowledgeable blockers require an explicit
          checkbox before the merge can proceed. Source and target must share project scope: a cross-project pair is a
          hard blocker, an open governance case on the source is a hard blocker, and a merge that would drop a source's
          project confinement or move the canonical record into a project proceeds only on an acknowledged warning.
          Under the hood the wizard drives the preview/execute API: the preview is
          read-only and reports conflicting field values, reverse references, typed relations, side-table collisions,
          affected row counts, and hard blockers; the caller explicitly resolves every conflict, then one atomic
          operation rewrites supported references and side tables, transfers record history, creates the
          retired-identifier alias, removes the source record, and records a correlated audit trail for the retired
          source, canonical target, and rewritten dependents. The alias keeps the retired entity's id and public id
          resolving to the canonical record with a redirect marker for authenticated lookups and, when the
          canonical record is published, for the @id:ar.access.public-catalog. Preview versions and an opaque
          participant fingerprint prevent stale applies, while restricted field values are flagged rather than
          disclosed and unsupported external identities remain blocked.

        - @id:ar.collaboration.audit Authorized users can inspect audit activity for workspace and domain changes.
          Field values from access-restricted field groups are scrubbed from an entry's recorded changes for viewers
          without view access to that group, mirroring the same redaction applied when viewing the entity directly.

    - @id:ar.authorization Administrators can control who can access, modify, review, and administer workspace content.

        - @id:ar.authorization.global-roles Platform administrators can manage global roles, platform-level access,
          and user assignments.

        - @id:ar.authorization.workspace-roles Administrators can assign workspace roles such as owner, administrator,
          editor, reviewer, and viewer.

        - @id:ar.authorization.entity-grants Administrators can grant targeted entity-level edit, contribution, or
          administration access (not view — that comes from workspace content access, team ownership, or these
          grants' own edit-capable roles) with scopes such as the entity itself or its subtree.

        - @id:ar.authorization.teams Administrators can create teams, manage memberships, and use team assignments in
          authorization decisions.

        - @id:ar.authorization.application-access Workspace administrators can control access to each
          application independently from workspace roles, from the Access tab of that application's entry in
          the "Applications & Capabilities" settings screen (visible to workspace administrators; the General
          tab is available to users with dashboard-management rights), granting all workspace members or selected people
          and teams. Ordinary members must still have workspace view access; global administrators and workspace role
          managers retain access, and removing a policy returns the application to administrator-only access.

        - @id:ar.authorization.project-scope Entities can be scoped to a single project, which excludes them from
          global listings and search while keeping them visible within that project's context.

    - @id:ar.import-export Users and administrators can move supported workspace, entity, project, and content data into
      and out of Arch Register.

        - @id:ar.import-export.workspace-export Authorized users can export selected or complete workspace data,
          including supported content, workspace capability configuration, typed relation schemas, typed relation
          instances, and applications (@id:ar.import-export.workspace-applications). Exported
          entity and relation data is scrubbed of access-restricted field groups per exporting user, mirroring the
          redaction applied when viewing those records directly. Filtered exports omit relations whose endpoint
          entities are not included, report safe diagnostics when field values are omitted, and record those
          omissions in archive diagnostics.

        - @id:ar.import-export.workspace-import Authorized users can validate, preview, and execute supported workspace
          imports. Entity and relation schema groups, field-group access controls, reusable shared fieldgroups,
          workspace
          capability bindings, their links, and schema-scoped entity drawer profiles are preserved with remapped
          references; relation endpoints follow remapped entity IDs and imported relation changes are captured in
          historical snapshots; imports
          preserve destination custom drawer profiles, report stale drawer references as non-fatal diagnostics, reject
          restricted values the importing caller cannot edit, redact restricted values from conflict previews, and
          report missing
          relation dependencies. Merging a conflicting file or page keeps the destination's content, document
          metadata, and revisions. The server limits uploaded size, entry count, and decompressed size, and rejects
          oversized archives before storing any import data.

        - @id:ar.import-export.workspace-applications Workspace exports and imports can include applications with
          their ordered dashboards (widgets, sidebar, icon) and access policies, plus workspace home dashboards.
          Personal and project dashboards are not included. Applications match by key; conflicts can be skipped,
          overwritten, merged, or renamed. Widget schema references follow remapped schema IDs, policy teams follow
          remapped teams, and policy users are not carried over. Overwrite replaces the access policy (clearing it
          when the archive has none), and archives containing an application without dashboards are rejected.

        - @id:ar.import-export.workspace-replication Workspace copies preserve schema field groups, shared fieldgroup
          links, field-group access-control semantics, workspace capability bindings, and schema-scoped entity drawer
          profiles while remapping
          workspace-local identifiers.

        - @id:ar.import-export.definition-import Workspace administrators can preview and atomically import selected
          schemas, reusable enums, active document types, and typed relation schemas from built-in templates or another
          administered workspace, including recursively resolved dependencies and remapped references. Cross-cutting
          dependencies can be mapped to one or more existing destination definitions; dependent schema patches are
          applied with the import atomically and versioned/audited. Built-in templates also apply their declared
          dashboard layout and authored entity drawer profiles when the administrator opts in.

        - @id:ar.import-export.entity-csv Users can import and export entity collections through CSV workflows.
          Columns for fields in access-restricted field groups are omitted from exported CSVs and import templates
          for viewers without view access to that group, mirroring the redaction applied elsewhere. Field values
          from access-restricted field groups are scrubbed from import previews, and CSV updates cannot write or
          clear fields in field groups the importer lacks edit access to. Multi-valued scalar fields are exported and
          imported as ordered JSON arrays.

        - @id:ar.import-export.relation-csv Users can import and export typed relation instances through CSV
          workflows. Exports include relation-schema and endpoint entity IDs plus fields when all rows share one
          relation type; mixed-type exports contain only the identifiers. Imports validate endpoint constraints and
          relation fields, then upsert by relation type and endpoint pair while respecting relation and field-group
          access controls.

    - @id:ar.integrations Arch Register exposes integration surfaces for external clients, content sources, event
      delivery, and scheduled work.

        - @id:ar.integrations.api External clients can use the documented API contract and API tokens to access
          supported Arch Register operations. The stable integration surface exposes entity schemas, typed relation
          schema metadata, paginated typed relation reads, entity-scoped typed relation traversal, and typed relation
          instance create/update/delete operations with capability checks, field-group redaction (including typed
          relation owner-field ACLs in audit entries), audit logging, and approval-policy enforcement. Administrators
          can create workspace-scoped API tokens backed by a system user,
          restricted to a chosen subset of role capabilities, with an optional expiry date, in addition to the
          personal API tokens available from account settings.

        - @id:ar.integrations.entity-sync External integrations holding the external-update capability can
          idempotently create or update an entity by a durable (source, external key) identity, distinct from the
          entity's internal id, so repeated submissions from a catalog importer converge on the same entity instead
          of creating duplicates.

        - @id:ar.integrations.api-specification-sync External integrations can atomically sync an API entity and
          its specification source through the versioned integration API. Sources are identified by a stable
          provider-scoped source key rather than an internal database ID and support bounded submitted documents,
          secure HTTPS refreshes, and link-only provenance. Repeated content is checksum-deduplicated into immutable
          revisions; manual and scheduled URL refreshes share the artifact refresh job path, while source failures
          preserve the last-known-good revision and expose stale/failed diagnostics. The Backstage example resolves
          inline and supported `$text`, `$json`, and `$yaml` definitions with its GitHub credentials, records source
          provenance, reports unsupported definitions as warnings, and only marks disappeared sources stale after a
          complete organization scan.

        - @id:ar.integrations.relation-sync External integrations holding the external-update capability can
          idempotently create or update a typed relation instance by a durable (source, external key) identity, the
          same pattern as entity sync, so repeated submissions from an integration converge on the same relation
          instead of creating duplicates. The "in"/"out" endpoints and schema are fixed at creation and cannot be
          changed by a later sync call. The Backstage catalog sync example discovers the API participation relation
          schemas and synchronizes Component/System provider and consumer references as stable typed-relation
          identities.

        - @id:ar.integrations.mcp External AI or automation clients can use the MCP server’s supported entity and
          typed-relation discovery, bounded traversal, and mutation tools. Typed relation mutations require the MCP
          mutation switch and `ent.edit`, while relation fields remain subject to field-group redaction and writes are
          audited.

        - @id:ar.integrations.webhooks Administrators can configure webhooks and inspect supported delivery behavior for
          workspace events, including typed-relation create, update, and delete events filtered by relation schema,
          plus governance workflow start, approval, rejection, change-request, escalation, and finalization events.

        - @id:ar.integrations.external-governance @status:experimental External workflow engines can use a dedicated
          integration API to create governance cases and inbox items, and to approve, reject, or request changes on
          external workflows. Workspace administrators can mark supported workflows as external so Arch Register
          retains the case and emits events while assignment routing, reminders, escalation, and internal approval
          requests are controlled by the external engine.

        - @id:ar.integrations.jobs Administrators can create and configure supported recurring jobs, inspect scheduled
          jobs, job servers, run history, and supported cancellation operations. In run history, administrators can resize
          columns and show, hide, or reorder them; Job, Status, and Action stay visible, and these adjustments are not
          persisted.

            - @id:ar.integrations.jobs.standard_jobs Administrators can configure a Technology End of Life job to
              hydrate mapped schema fields from endoflife.date while recording those fields as scheduled integration
              data. The job preserves stored Security Support Until dates when the provider date is missing or invalid.
              Entity versions created by the job capture recalculated derived fields.

            - @id:ar.integrations.jobs.currency-rates The system refreshes a shared daily currency-rate snapshot for
              currency rollups and retains the last successful snapshot when the provider is unavailable.

        - @id:ar.integrations.automation-rules Workspace administrators can define, edit, and delete workspace-scoped
          automation rules that match entity or typed-relation triggers (creation, deletion, or a field change; entity
          rules also support lifecycle transitions) and an optional set of field conditions, then run one or more
          configured actions — recording an audit note, sending an in-app notification, or setting a field value on the
          triggering subject. Conditions support equality, emptiness, and (for number, currency, and
          rating/derived-number
          fields) numeric comparison operators (greater than, greater than or equal, less than, less than or equal).
          Field
          conditions and
          field-targeting actions respect the rule author's current field-group access, and field references must remain
          available in the applicable entity or relation schema. Rules are matched synchronously on every entity
          mutation
          and rechecked before asynchronous actions execute, so access revocation, field reassignment, or removed fields
          cannot leave an existing rule with restricted or stale access. Rule definitions redact stored literals
          associated
          with restricted or unavailable field references for callers without field-group view access, while retaining
          field
          identifiers.
          Administrators can inspect recent rule runs, including failures, from workspace settings.

        - @id:ar.integrations.external-content @status:experimental Configured external content providers can be mounted
          and synchronized into supported workspace content workflows.

    - @id:ar.ai @status:experimental Users can use configured AI workflows to explore workspace information and extract
      structured records.

        - @id:ar.ai.assistant @status:experimental Users can hold workspace-scoped AI conversations and inspect
          persisted conversation history when AI is configured. Field values from access-restricted field groups
          are scrubbed from the assistant's entity search, preview, and detail results, and writes to a restricted
          field through the assistant are blocked, consistent with the equivalent REST/oRPC entity operations.

        - @id:ar.ai.entity-extraction @status:experimental Users can submit supported content to an AI extraction
          workflow, review parsed entities, and accept selected results.

        - @id:ar.ai.diagram-extraction @status:experimental Users can upload an image of an architecture diagram and
          have a vision-capable AI model propose entities and relations. They review the proposals next to the image,
          edit names and types, optionally link a component to a suggested existing entity, and choose which to add;
          nothing is saved until they confirm. Created entities record the import in the audit log.

        - @id:ar.ai.spreadsheet-extraction @status:experimental Users can upload an Excel (.xlsx) workbook, choose which
          sheets to import, and have AI propose entities and relations from the rows. They review the proposals,
          edit names and types, optionally link a row to a suggested existing entity, and choose which to add;
          nothing is saved until they confirm. Created entities record the import in the audit log.

        - @id:ar.ai.document-actions @status:experimental Users who can view a document can launch document type-defined
          interactive AI actions from the document sidebar, running a predefined prompt read-only against the document's
          body, metadata, type, and location, and can continue the temporary result in an AI conversation.

        - @id:ar.ai.metadata-generation @status:experimental Document type-defined AI metadata generators run
          automatically, read-only, a short time after an effective body or metadata change, producing one validated
          value per generator's target field; a generator's target field must be marked externally managed with kind AI.
          The previous value and generation details (explanation, findings, status, timestamp, source revision,
          generator version) stay visible but are marked outdated as soon as the document changes, and a further edit
          while generation is running discards its result and reschedules against the latest revision. A failed
          generation is retried once before its failure notice is retained. Successful values are written to document
          history under a dedicated AI system actor rather than the editing user, so they do not themselves trigger
          another generation run. Changing a generator's prompt or configuration marks existing results outdated without
          regenerating until the next document edit. Every such update, successful or failed, is recorded in the
          workspace audit log alongside the previous and new values.

        - @id:ar.ai.configuration Administrators can configure the AI provider and workspace-level AI settings.
