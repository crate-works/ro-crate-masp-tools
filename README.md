# RO-Crate MASP tools

Command-line tools for working with [RO-Crate MASP](https://github.com/Language-Research-Technology/ro-crate-masp) (Machine Actionable Schemas and Profiles) profile and schema crates.

Validation is not here: use [`@crate-works/ro-crate-masp-validator`](https://github.com/crate-works/ro-crate-masp-validator), which these tools depend on.

These tools came from the [ro-crate-masp](https://github.com/Language-Research-Technology/ro-crate-masp) repository, where their earlier git history remains.

## Install

```bash
npm install --save-dev @crate-works/ro-crate-masp-tools
```

This puts the commands below on the path for `npm exec` and npm scripts.

## Tools

| Command | What it does |
| --- | --- |
| `generate-masp-docs` | Profile/schema crate + `*-text.md` template → markdown and HTML documentation. `-x` syncs `ro-crate-metadata.json` ↔ `ro-crate-metadata.xlsx` first (the newer file wins). `--multi-page` for large schemas such as schema.org. |
| `generate-mode-file` | Writes a minimal [Crate-O](https://github.com/crate-works/crate-o) mode file (metadata, groups, lookups, enabled classes; no `classes`) and links it from the profile crate. |
| `mode-to-masp` | Converts a full Crate-O mode file into a MASP profile crate. |
| `generate-schema-org-crate` | Fetches the schema.org JSON-LD dump and converts it into a MASP schema crate. Writes `schemas/schema-org/schema-crate/ro-crate-metadata.json` under the current directory unless given `--output`. |
| `infer-masp` | Infers a MASP schema or profile crate from one or more RO-Crates. |
| `scripts/owl-to-masp.py` | OWL/RDFS ontology → MASP schema crate: namespace filter, merging several inputs, instances → ItemLists, provenance. Run with `uv run`. See [scripts/owl-to-masp.spec.md](scripts/owl-to-masp.spec.md). |

### generate-masp-docs

```bash
npx generate-masp-docs [-x] [--multi-page] <profile-crate/ro-crate-metadata.json> <profile-text.md> [output.md]
```

The output defaults to `profile-documentation.md` for profile crates and
`schema-documentation.md` for schema crates, next to the crate. The template uses
placeholders such as `${rules.all}` and `${rules.allItemLists}` for the generated
rule summaries. Links in the generated provenance note point into the git
repository that holds the profile.

### generate-mode-file

```bash
npx generate-mode-file \
  --output profiles/ldac/profile-crate/crate-o-mode.json \
  --update-profile profiles/ldac/profile-crate/ro-crate-metadata.json
```

Add `--input <mode.json>` to start from an existing full mode file (its `classes` section is dropped).

### mode-to-masp

```bash
npx mode-to-masp --mode-file crate-o-mode.json --profile-crate profiles/my-profile/profile-crate
```

### infer-masp

```bash
npx infer-masp --schema \
  --input crates/udhr \
  --schema-input schemas/schema-org/schema-crate/ro-crate-metadata.json \
  --output inferred-schema-crate \
  --generate-docs
```

Repeat `--input` for each crate and `--schema-input` for each existing JSON-LD
schema source used to identify known terms, property ranges, and descriptions.
Without `--output`, schema inference writes to `inferred-schema-crate` and
profile inference writes to `inferred-profile-crate`.
Instead of `--input`, set `inputCrates` in `--config`; local config paths are
resolved relative to the config file. If both are provided, explicit `--input`
values take precedence.
Schema sources can be local files or HTTP(S) URLs that return JSON-LD with an
`@graph` array. `--output` accepts a crate directory or a
direct path to `ro-crate-metadata.json`. The script creates `schema-text.md` with `${rules.all}`
if it does not exist; `--generate-docs` runs `generate-masp-docs` using that
template. Missing entity references use the type known from an input schema or
`schema:Thing` if no range is known.
Literal values that would otherwise infer as `schema:Text` are inferred as
`schema:Date` when they are valid calendar dates in exact `YYYY-MM-DD` form.
This also applies to `xsd:string`-typed values; other text and untyped date-time
strings remain `schema:Text`.

Use `--profile` to generate a profile crate. It creates a base class per observed
type set and a subclass for each unique property set found on entities of that
type. If a base type has only one effective property set (including after
applying collapse configuration), its properties and constraints are put
directly on the base class instead of creating a redundant subclass. Subclasses
are emitted when a base type has multiple effective property sets. To merge
subclasses, inspect their IDs in the generated crate or profile documentation,
add them to the profile config's `collapse` field, then rerun inference with
that config. Each collapse group must contain at least two generated subclass
IDs from the same base class; do not include the base class ID. The merged class
has the union of their properties, and properties not shared by every collapsed
subclass become optional. Profile property names and labels include their owning specialized
class in parentheses, so a property used by multiple classes is clear in
generated documentation.
Generated IDs use readable term names without opaque suffixes by default.
When local names collide, namespace/source-term slugs disambiguate them;
profile subclass IDs include their property sets, and profile property IDs
include their owning class.
Profile output creates `profile-text.md` if it does not exist; `--generate-docs`
uses the corresponding template in either mode. Generated profile documentation
shows each class's parent and lists direct subclasses on their base class.

To configure profile inference, pass `--config <path>`. For example,
`infer-masp.json` can contain profile settings and schema sources:

```json
{
  "inputCrates": [
    "../crates/udhr1/ro-crate-metadata.json",
    "../crates/udhr2/ro-crate-metadata.json"
  ],
  "schemas": [
    {
      "prefix": "ldac",
      "namespace": "https://w3id.org/ldac/terms#",
      "source": "https://language-research-technology.github.io/ldac-profile/masp-schema/schema-crate/ro-crate-metadata.json",
      "includeAll": true
    },
    {
      "prefix": "schema",
      "namespace": "http://schema.org/",
      "source": "https://language-research-technology.github.io/ro-crate-masp-examples/schemas/schema-org/schema-crate/ro-crate-metadata.json",
      "includeAll": false
    }
  ],
  "noSubclassesFor": ["http://schema.org/MediaObject"],
  "itemLists": ["subject"],
  "collapse": [
    [
      "#profile_DataReuseLicense_description_name",
      "#profile_DataReuseLicense_description_name_allowTextIndex"
    ]
  ]
}
```

The `collapse` example combines two `DataReuseLicense` subclasses. In this
example, `allowTextIndex` becomes optional because it occurs in only one
subclass. IDs are profile-specific: copy the exact subclass IDs from the
initial output's `ro-crate-metadata.json` or documentation. Each inner array is
one group; multiple groups may be provided. Do not include the base class ID.
No separate review file is generated.

`inputCrates` and `schemas` can also be used with `--schema`; each local path is
resolved relative to the config file. If `--input` is given, those CLI inputs
are used instead of `inputCrates`. At least one input source must be provided
by CLI or config. Each schema entry's `source` can be a local path or URL.
Configured prefixes are applied while reading input crates and schema sources.
Repeatable `--schema-input` sources are loaded before configured sources; when
sources describe the same entity, the later source wins.
Set a schema entry's `includeAll` to `true` to add its declared terms to the
generated schema or profile, including schema-descriptor terms and referenced
support entities such as classes and ItemLists. The default is `false`, which
uses the source only to inform inference (for example, descriptions and known
ranges). In profile mode, included properties are represented by profile-local
specializations of the source properties rather than direct imports. Observed
properties use inferred profile constraints; unobserved properties retain their
schema definitions, append readable schema-domain names to their `name` and
`rdfs:label`, and include the domain names in their profile property IDs.
Included classes are also represented by profile-local specializations: inferred
classes are reused when they specialize the source class, and unobserved classes
are added as local specializations. Original included class entities are omitted,
and references between included schema entities are updated to the local class
IDs while `prov:specializationOf` retains the source class IDs.
Schema mode continues to import the source properties directly.

Descriptions are copied from matching schema entities to inferred classes and
properties. The tool reads `description`, `schema:description`, `rdfs:comment`,
or `dct:description`; distinct descriptions for a class based on multiple types
are joined with a blank line. Profile subclasses inherit their base class
description. These are editable defaults in the generated crate.

Use `itemLists` to list properties whose values are known to be members of
schema-defined `ItemList`s. Each property is resolved through the input and
schema contexts; its schema range must identify an `ItemList`, which is then
used as the property's range and included in the generated crate. Item-list
membership is also inferred when an observed value matches an `itemListElement`
of an `ItemList` declared as that property's schema range. Matching uses
expanded IDs, not namespace prefixes alone.

Configured `noSubclassesFor` types are matched against types in the input crates.
Their observed properties are collected on the base class; properties not
present on every instance are optional. Values can be full IRIs, compact terms,
or local names resolved through the crate contexts.

Set `--license <value>` or replace the default `TODO: choose a licence` before
publishing the generated crate.

### owl-to-masp

```bash
uv run scripts/owl-to-masp.py -i ontology.ttl -o schemas/my-schema -n https://example.org/ns#
```

`-i` can be repeated to merge ontologies. See `--help` for the other options.

## Development

```bash
npm install
npm test                    # Mocha tests
npm run test:owl-to-masp    # pytest tests for owl-to-masp.py (needs uv)
```

Test fixtures live in `test_data/`; they do not depend on network access at test
time. The profile inference tests use a compact structural subset of the
[UDHR Translations with SubCollections example](https://github.com/Language-Research-Technology/test-collections/tree/main/UDHR-Translations-w-SubCollections),
which is available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Publishing

Publishing to npm is done by `.github/workflows/publish.yml` when a GitHub release is published:

1. Bump `version` in `package.json` (e.g. `npm version patch`) and push the commit and tag.
2. Create a GitHub release from the tag. The workflow runs the tests and publishes to npm with provenance.

The workflow uses npm trusted publishing, so no token is stored in GitHub. It has to be set up once by a member of the @crate-works npm org (version 0.1.0 was published by hand): `npm trust github @crate-works/ro-crate-masp-tools --file publish.yml --repo crate-works/ro-crate-masp-tools` (or on npmjs.com: package Settings → Trusted Publisher → GitHub Actions).

## Licence

Apache-2.0
