#!/usr/bin/env node

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { ROCrate } = require("ro-crate");

const sourceGraphs = new WeakMap();
const DEFAULT_OUTPUT_DIRECTORIES = {
  schema: "inferred-schema-crate",
  profile: "inferred-profile-crate",
};
const DEFAULT_PREFIXES = {
  "@vocab": "http://schema.org/",
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  schema: "http://schema.org/",
  xsd: "http://www.w3.org/2001/XMLSchema#",
};
const ARRAY_SCHEMA_PROPERTIES = new Set([
  "http://schema.org/domainIncludes",
  "http://schema.org/hasPart",
  "http://schema.org/itemListElement",
  "http://schema.org/rangeIncludes",
  "http://www.w3.org/2000/01/rdf-schema#subClassOf",
]);
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseArgs(argv) {
  const options = {
    inputs: [],
    schemas: [],
    output: null,
    license: "TODO: choose a licence",
    mode: null,
    generateDocs: false,
    config: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--schema") {
      if (options.mode) throw new Error("Choose either --schema or --profile, not both.");
      options.mode = "schema";
    } else if (arg === "--profile") {
      if (options.mode) throw new Error("Choose either --schema or --profile, not both.");
      options.mode = "profile";
    } else if (arg === "--input" || arg === "-i") {
      options.inputs.push(requireOptionValue(argv, ++i, arg));
    } else if (arg === "--schema-input") {
      options.schemas.push(requireOptionValue(argv, ++i, arg));
    } else if (arg === "--config") {
      if (options.config) throw new Error("--config can only be specified once.");
      options.config = requireOptionValue(argv, ++i, arg);
    } else if (arg === "--license") {
      options.license = requireOptionValue(argv, ++i, arg);
    } else if (arg === "--generate-docs") {
      options.generateDocs = true;
    } else if (arg === "--output" || arg === "-o") {
      options.output = requireOptionValue(argv, ++i, arg);
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!options.help && !options.mode) {
    throw new Error("Choose schema inference with --schema or profile inference with --profile.");
  }
  if (!options.output && options.mode) {
    options.output = path.join(
      process.cwd(),
      DEFAULT_OUTPUT_DIRECTORIES[options.mode],
      "ro-crate-metadata.json"
    );
  }
  return options;
}

function requireOptionValue(argv, index, option) {
  if (!argv[index] || argv[index].startsWith("-")) {
    throw new Error(`${option} requires a value.`);
  }
  return argv[index];
}

function usage() {
  return [
    "Usage: infer-masp (--schema | --profile) [--input <crate-directory-or-metadata.json>] [options]",
    "",
    "Options (provide --input or inputCrates in --config):",
    "  -i, --input <path>       RO-Crate directory or metadata JSON (repeatable; overrides config)",
    "      --schema-input <path-or-url> Existing schema JSON-LD source (repeatable)",
    "      --license <value>    Output crate license (default: TODO placeholder)",
    "  -o, --output <path>      Output crate directory or metadata JSON path",
    "      --schema             Infer a schema",
    "      --profile            Infer a profile",
    "      --config <path>      Inference config JSON (inputCrates, schemas/includeAll, itemLists; noSubclassesFor/collapse in profile mode)",
    "      --generate-docs     Run generate-masp-docs after writing the crate",
    "  -h, --help               Show this help",
  ].join("\n");
}

async function readCratePath(source, additionalContext = {}) {
  let metadata;
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching JSON-LD source ${source}`);
    }
    metadata = await response.json();
  } else {
    const metadataPath = fs.statSync(source).isDirectory()
      ? path.join(source, "ro-crate-metadata.json")
      : source;
    metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  }
  if (!metadata || !Array.isArray(metadata["@graph"])) {
    throw new Error(`Expected JSON-LD with an @graph array in ${source}`);
  }
  if (Object.keys(additionalContext).length > 0) {
    const contexts = Array.isArray(metadata["@context"])
      ? metadata["@context"]
      : metadata["@context"] === undefined
        ? []
        : [metadata["@context"]];
    metadata["@context"] = [...contexts, additionalContext];
  }
  const crate = new ROCrate(metadata, { array: true, link: false });
  await crate.resolveContext();
  sourceGraphs.set(crate, metadata["@graph"]);
  return crate;
}

function crateGraph(crate) {
  return crate.getGraph(true);
}

function rawCrateGraph(crate) {
  return sourceGraphs.get(crate) || crate.getGraph(true);
}

function expandTerm(term, crate) {
  if (typeof term !== "string" || term.startsWith("@")) return term;
  const resolved = crate.resolveTerm(term);
  if (resolved && !resolved.startsWith("undefined")) return resolved;

  const compactTerm = /^([^:]+):(.+)$/.exec(term);
  const contexts = Array.isArray(crate.context) ? crate.context : [crate.context];
  for (const context of [...contexts].reverse()) {
    if (!context || typeof context !== "object") continue;
    if (compactTerm) {
      const definition = context[compactTerm[1]];
      const namespace = typeof definition === "string"
        ? definition
        : definition?.["@id"];
      if (
        typeof namespace === "string" &&
        (namespace.endsWith("/") || namespace.endsWith("#"))
      ) {
        return `${namespace}${compactTerm[2]}`;
      }
    } else if (
      !term.startsWith("#") &&
      !term.startsWith("/") &&
      !term.startsWith(".") &&
      typeof context["@vocab"] === "string"
    ) {
      return `${context["@vocab"]}${term}`;
    }
  }
  if (compactTerm) {
    const namespace = DEFAULT_PREFIXES[compactTerm[1]];
    if (namespace) return `${namespace}${compactTerm[2]}`;
  } else if (
    !term.startsWith("#") &&
    !term.startsWith("/") &&
    !term.startsWith(".") &&
    DEFAULT_PREFIXES["@vocab"]
  ) {
    return `${DEFAULT_PREFIXES["@vocab"]}${term}`;
  }
  return term;
}

function expandId(id, crate) {
  if (typeof id !== "string") return id;
  if (!id.includes(":")) return id;
  return expandTerm(id, crate);
}

function expandSchemaReference(id, crate, sourceEntities) {
  if (typeof id !== "string") return id;
  const expandedId = expandId(id, crate);
  if (sourceEntities.has(expandedId) || id.startsWith("#")) return expandedId;
  return expandTerm(id, crate) || expandedId;
}

function normalizeSchemaEntity(entity, crate, sourceEntities) {
  if (Array.isArray(entity)) {
    return entity.map((value) => normalizeSchemaEntity(value, crate, sourceEntities));
  }
  if (!entity || typeof entity !== "object") return entity;

  const normalized = {};
  for (const [key, value] of Object.entries(entity)) {
    if (key === "@id") {
      normalized[key] = expandSchemaReference(value, crate, sourceEntities);
    } else if (key === "@type") {
      normalized[key] = Array.isArray(value)
        ? value.map((type) => expandTerm(type, crate))
        : expandTerm(value, crate);
    } else {
      const normalizedKey = key.startsWith("@") ? key : expandTerm(key, crate);
      const normalizedValue = normalizeSchemaEntity(value, crate, sourceEntities);
      normalized[normalizedKey || key] = ARRAY_SCHEMA_PROPERTIES.has(normalizedKey)
        ? asArray(normalizedValue)
        : normalizedValue;
    }
  }
  return normalized;
}

function isRdfPropertyEntity(entity, crate) {
  const rdfPropertyIri = `${DEFAULT_PREFIXES.rdf}Property`;
  return asArray(entity["@type"]).some((type) =>
    type === "rdf:Property" ||
    type === rdfPropertyIri ||
    expandTerm(type, crate) === rdfPropertyIri
  );
}

function isRdfsClassEntity(entity, crate) {
  const rdfsClassIri = `${DEFAULT_PREFIXES.rdfs}Class`;
  return asArray(entity["@type"]).some((type) =>
    type === "rdfs:Class" ||
    type === rdfsClassIri ||
    expandTerm(type, crate) === rdfsClassIri
  );
}

function profileSchemaClassMetadata(entity, crate) {
  const excludedTerms = new Set([
    "@id",
    "@type",
    "name",
    "rdfs:label",
    "description",
    "rdfs:comment",
    "prov:specializationOf",
    "isPartOf",
    "http://schema.org/name",
    "http://www.w3.org/2000/01/rdf-schema#label",
    "http://schema.org/description",
    "http://www.w3.org/2000/01/rdf-schema#comment",
    "http://www.w3.org/ns/prov#specializationOf",
    "http://schema.org/isPartOf",
  ]);
  return Object.fromEntries(
    Object.entries(entity).filter(([key]) =>
      !excludedTerms.has(key.startsWith("@") ? key : expandTerm(key, crate) || key)
    )
  );
}

function remapSchemaClassReferences(value, classIdsBySource, parentProperty = "") {
  if (Array.isArray(value)) {
    return value.map((item) =>
      remapSchemaClassReferences(item, classIdsBySource, parentProperty)
    );
  }
  if (!value || typeof value !== "object") return value;

  const remapped = {};
  for (const [key, member] of Object.entries(value)) {
    if (key === "@type") {
      remapped[key] = Array.isArray(member)
        ? member.map((type) => classIdsBySource.get(type) || type)
        : classIdsBySource.get(member) || member;
    } else if (
      key === "@id" &&
      parentProperty !== "prov:specializationOf" &&
      parentProperty !== "http://www.w3.org/ns/prov#specializationOf"
    ) {
      remapped[key] = classIdsBySource.get(member) || member;
    } else {
      remapped[key] = remapSchemaClassReferences(member, classIdsBySource, key);
    }
  }
  return remapped;
}

function profileSchemaPropertyMetadata(entity, crate, observed) {
  const excludedTerms = new Set([
    "@id",
    "@type",
    "name",
    "rdfs:label",
    "prov:specializationOf",
    "isPartOf",
    "http://schema.org/name",
    "http://www.w3.org/2000/01/rdf-schema#label",
    "http://www.w3.org/ns/prov#specializationOf",
    "http://schema.org/isPartOf",
  ]);
  if (observed) {
    for (const term of [
      "description",
      "rdfs:comment",
      "domainIncludes",
      "rangeIncludes",
      "sh:minCount",
      "sh:maxCount",
      "http://schema.org/description",
      "http://www.w3.org/2000/01/rdf-schema#comment",
      "http://schema.org/domainIncludes",
      "http://schema.org/rangeIncludes",
      "http://www.w3.org/ns/shacl#minCount",
      "http://www.w3.org/ns/shacl#maxCount",
    ]) {
      excludedTerms.add(term);
    }
  }
  return Object.fromEntries(
    Object.entries(entity).filter(([key]) =>
      !excludedTerms.has(key.startsWith("@") ? key : expandTerm(key, crate) || key)
    )
  );
}

function includeAllSchemaEntities(crate) {
  const graph = crateGraph(crate);
  const sourceEntities = new Map();
  for (const entity of graph) {
    if (entity["@id"]) sourceEntities.set(expandId(entity["@id"], crate), entity);
  }
  const descriptor = graph.find((entity) => {
    const types = asArray(entity["@type"]).map((type) => expandTerm(type, crate));
    if (!types.includes(expandTerm("ResourceDescriptor", crate))) return false;
    const role = asArray(schemaEntityProperty(entity, "hasRole", crate));
    return role.some((value) => {
      const id = typeof value === "string" ? value : value?.["@id"];
      return id && expandSchemaReference(id, crate, sourceEntities) ===
        "http://www.w3.org/ns/dx/prof/role/schema";
    });
  });
  if (!descriptor || !schemaEntityProperty(descriptor, "hasPart", crate)) {
    throw new Error(
      "A schema configured with includeAll must have a schema ResourceDescriptor with hasPart."
    );
  }

  const descriptorId = expandId(descriptor["@id"], crate);
  const selectedIds = new Set();
  const pendingIds = [];
  const selectReference = (value) => {
    const id = typeof value === "string" ? value : value?.["@id"];
    if (!id) return;
    const expandedId = expandSchemaReference(id, crate, sourceEntities);
    if (sourceEntities.has(expandedId) && !selectedIds.has(expandedId)) {
      selectedIds.add(expandedId);
      pendingIds.push(expandedId);
    }
  };

  for (const part of asArray(schemaEntityProperty(descriptor, "hasPart", crate))) {
    selectReference(part);
  }
  for (const entity of graph) {
    const isPartOf = asArray(schemaEntityProperty(entity, "isPartOf", crate));
    if (isPartOf.some((part) => {
      const id = typeof part === "string" ? part : part?.["@id"];
      return id && expandSchemaReference(id, crate, sourceEntities) === descriptorId;
    })) {
      selectReference(entity);
    }
  }

  const dependencies = [
    "domainIncludes",
    "rangeIncludes",
    "itemListElement",
    "rdfs:subClassOf",
  ];
  while (pendingIds.length > 0) {
    const id = pendingIds.pop();
    const entity = sourceEntities.get(id);
    for (const property of dependencies) {
      for (const reference of asArray(schemaEntityProperty(entity, property, crate))) {
        selectReference(reference);
      }
    }
  }

  return [...selectedIds].map((id) =>
    normalizeSchemaEntity(sourceEntities.get(id), crate, sourceEntities)
  );
}

function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function stableKey(types) {
  return JSON.stringify([...new Set(types)].sort());
}

function slugIdentifier(value) {
  return String(value)
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "_")
    .replace(/^_+|_+$/g, "") || "term";
}

function stableProfileKey(classKey, properties) {
  return JSON.stringify([classKey, [...new Set(properties)].sort()]);
}

function classId(types) {
  return `#class_${slugIdentifier(types.map(localName).join("_") || "Untyped")}`;
}

function classIdWithNamespaces(types) {
  const label = slugIdentifier(types.map(localName).join("_") || "Untyped");
  const namespaces = types
    .map((type) => `${slugIdentifier(localName(type))}_${iriNamespaceSlug(type)}`)
    .join("_");
  return `#class_${label}_${namespaces}`;
}

function profileClassId(types, properties) {
  const classLabel = slugIdentifier(types.map(localName).join("_") || "Untyped");
  const propertyLabel = properties.length
    ? slugIdentifier([...properties].sort().map(localName).join("_"))
    : "no_properties";
  return `#profile_${classLabel}_${propertyLabel}`;
}

function profileClassIdWithNamespaces(types, properties) {
  const classLabel = slugIdentifier(types.map(localName).join("_") || "Untyped");
  const propertyLabel = properties.length
    ? slugIdentifier([...properties].sort().map(localName).join("_"))
    : "no_properties";
  const terms = [...types, ...properties]
    .map((term) => `${slugIdentifier(localName(term))}_${iriNamespaceSlug(term)}`)
    .join("_");
  return `#profile_${classLabel}_${propertyLabel}_${terms}`;
}

function iriNamespaceSlug(iri) {
  const value = String(iri);
  const separator = Math.max(value.lastIndexOf("#"), value.lastIndexOf("/"));
  const namespace = separator >= 0 ? value.slice(0, separator) : value;
  return slugIdentifier(namespace.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, ""));
}

function assignReadableIds(items, baseId, disambiguatedId, uniqueKey, reservedIds = new Set()) {
  const candidates = items.map(baseId);
  const candidateCounts = new Map();
  for (const candidate of candidates) {
    candidateCounts.set(candidate, (candidateCounts.get(candidate) || 0) + 1);
  }
  const ids = candidates.map((candidate, index) =>
    candidateCounts.get(candidate) > 1 || reservedIds.has(candidate)
      ? disambiguatedId(items[index])
      : candidate
  );
  const idsByValue = new Map();
  ids.forEach((id, index) => {
    if (!idsByValue.has(id)) idsByValue.set(id, []);
    idsByValue.get(id).push(index);
  });
  const needsFallback = new Set();
  for (const [id, indexes] of idsByValue) {
    if (indexes.length > 1 || reservedIds.has(id)) {
      indexes.forEach((index) => needsFallback.add(index));
    }
  }
  for (const index of needsFallback) {
    ids[index] = `${disambiguatedId(items[index])}_${encodeURIComponent(uniqueKey(items[index]))}`;
  }
  const finalIds = new Set();
  for (const id of ids) {
    if (reservedIds.has(id) || finalIds.has(id)) {
      throw new Error(`Could not create a unique readable identifier for ${id}.`);
    }
    finalIds.add(id);
  }
  return ids;
}

function assignClassRecordIds(classRecords) {
  const records = [...classRecords.values()];
  const ids = assignReadableIds(
    records,
    (record) => classId(record.types),
    (record) => classIdWithNamespaces(record.types),
    (record) => stableKey(record.types)
  );
  records.forEach((record, index) => {
    record.id = ids[index];
  });
}

function localName(iri) {
  const value = String(iri);
  return value.slice(Math.max(value.lastIndexOf("#"), value.lastIndexOf("/")) + 1);
}

function labelFor(iri, vocabulary) {
  const entity = vocabulary.get(iri)?.entity;
  return labelValue(entity?.name) ||
    labelValue(entity?.["rdfs:label"]) ||
    labelValue(entity?.[`${DEFAULT_PREFIXES.rdfs}label`]) ||
    localName(iri) ||
    iri;
}

function isSchemaClass(entity, crate) {
  const types = asArray(entity["@type"]).map((type) => expandTerm(type, crate));
  return types.includes("rdfs:Class") ||
    types.includes(`${DEFAULT_PREFIXES.rdfs}Class`);
}

function schemaPropertyRanges(propertyId, vocabulary) {
  const entry = vocabulary.get(propertyId);
  if (!entry) return [];

  const rangeProperty = expandTerm("rangeIncludes", entry.crate);
  const rawRanges =
    entry.entity[rangeProperty] ??
    entry.entity.rangeIncludes ??
    entry.entity["schema:rangeIncludes"] ??
    entry.entity["http://schema.org/rangeIncludes"];

  return asArray(rawRanges)
    .map((range) => {
      const id = typeof range === "string" ? range : range?.["@id"];
      return id ? expandTerm(id, entry.crate) : undefined;
    })
    .filter(Boolean);
}

function schemaEntityProperty(entity, property, crate) {
  const expandedProperty = expandTerm(property, crate);
  return entity[expandedProperty] ??
    entity[property] ??
    entity[`schema:${property}`] ??
    entity[`http://schema.org/${property}`] ??
    entity[`https://schema.org/${property}`];
}

function isItemList(entity, crate) {
  return asArray(entity["@type"])
    .map((type) => expandTerm(type, crate))
    .some((type) =>
      type === "http://schema.org/ItemList" ||
      type === "https://schema.org/ItemList" ||
      type === "ItemList"
    );
}

function itemListIndex(vocabulary) {
  const byId = new Map();
  const byElement = new Map();
  for (const [id, entry] of vocabulary) {
    if (!isItemList(entry.entity, entry.crate)) continue;
    const sourceElements = asArray(schemaEntityProperty(
      entry.entity,
      "itemListElement",
      entry.crate
    ));
    const itemListElements = sourceElements
      .map((element) => {
        if (element && typeof element === "object" && element["@id"]) {
          return { "@id": expandId(element["@id"], entry.crate) };
        }
        if (element && typeof element === "object" && "@value" in element) {
          return {
            "@value": element["@value"],
            ...(element["@language"] ? { "@language": element["@language"] } : {}),
            ...(element["@type"]
              ? { "@type": expandTerm(element["@type"], entry.crate) }
              : {}),
          };
        }
        return element;
      })
      .filter((element) => element !== undefined && element !== null);
    const elementIds = sourceElements
      .map((element) => {
        const elementId = typeof element === "string" ? element : element?.["@id"];
        return elementId ? expandId(elementId, entry.crate) : undefined;
      })
      .filter(Boolean);
    byId.set(id, {
      id,
      ...entry,
      itemListElements,
      description: descriptionFor(id, vocabulary),
    });
    for (const elementId of elementIds) {
      if (!byElement.has(elementId)) byElement.set(elementId, new Set());
      byElement.get(elementId).add(id);
    }
  }
  return { byId, byElement };
}

function itemListEntityForOutput(itemList) {
  const { entity, crate, id, itemListElements, description } = itemList;
  const name = labelValue(schemaEntityProperty(entity, "name", crate)) ||
    labelValue(entity["rdfs:label"]) ||
    labelValue(entity[`${DEFAULT_PREFIXES.rdfs}label`]);
  const listDescription = description ||
    labelValue(schemaEntityProperty(entity, "description", crate));
  const domainIds = asArray(schemaEntityProperty(entity, "domainIncludes", crate))
    .map((domain) => {
      const domainId = typeof domain === "string" ? domain : domain?.["@id"];
      return domainId ? expandId(domainId, crate) : undefined;
    })
    .filter(Boolean);
  return {
    "@id": id,
    "@type": "ItemList",
    ...(name ? { name } : {}),
    ...(listDescription ? { description: listDescription } : {}),
    ...(domainIds.length > 0
      ? { domainIncludes: domainIds.map((domainId) => ({ "@id": domainId })) }
      : {}),
    ...(itemListElements.length > 0
      ? { itemListElement: itemListElements }
      : {}),
  };
}

function labelValue(value) {
  const first = asArray(value)[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && typeof first["@value"] === "string") {
    return first["@value"];
  }
  return undefined;
}

function descriptionFor(iri, vocabulary) {
  const entry = vocabulary.get(iri);
  if (!entry) return undefined;
  const { entity, crate } = entry;
  const properties = new Set([
    expandTerm("description", crate),
    expandTerm("schema:description", crate),
    expandTerm("rdfs:comment", crate),
    expandTerm("dct:description", crate),
    "description",
    "schema:description",
    "rdfs:comment",
    "dct:description",
    "http://schema.org/description",
    "https://schema.org/description",
    "http://www.w3.org/2000/01/rdf-schema#comment",
    "http://purl.org/dc/terms/description",
  ]);
  for (const property of properties) {
    const description = labelValue(entity[property]);
    if (description) return description;
  }
  return undefined;
}

function descriptionsFor(iris, vocabulary) {
  const descriptions = [...new Set(
    iris.map((iri) => descriptionFor(iri, vocabulary)).filter(Boolean)
  )];
  return descriptions.length > 0 ? descriptions.join("\n\n") : undefined;
}

function isValidIsoDate(value) {
  if (typeof value !== "string" || !ISO_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function literalRange(value, crate, typedValue) {
  let range;
  if (typedValue?.["@type"]) {
    const type = expandTerm(typedValue["@type"], crate);
    const mapped = {
      "http://www.w3.org/2001/XMLSchema#boolean": "schema:Boolean",
      "http://www.w3.org/2001/XMLSchema#date": "schema:Date",
      "http://www.w3.org/2001/XMLSchema#dateTime": "schema:DateTime",
      "http://www.w3.org/2001/XMLSchema#anyURI": "schema:URL",
      "http://www.w3.org/2001/XMLSchema#decimal": "schema:Number",
      "http://www.w3.org/2001/XMLSchema#double": "schema:Number",
      "http://www.w3.org/2001/XMLSchema#float": "schema:Number",
      "http://www.w3.org/2001/XMLSchema#int": "schema:Integer",
      "http://www.w3.org/2001/XMLSchema#integer": "schema:Integer",
      "http://www.w3.org/2001/XMLSchema#language": "schema:Text",
      "http://www.w3.org/2001/XMLSchema#normalizedString": "schema:Text",
      "http://www.w3.org/2001/XMLSchema#nonNegativeInteger": "schema:Integer",
      "http://www.w3.org/2001/XMLSchema#positiveInteger": "schema:Integer",
      "http://www.w3.org/2001/XMLSchema#string": "schema:Text",
      "http://www.w3.org/2001/XMLSchema#token": "schema:Text",
    }[type];
    range = mapped || type;
  } else if (typeof value === "boolean") {
    range = "schema:Boolean";
  } else if (typeof value === "number") {
    range = Number.isInteger(value) ? "schema:Integer" : "schema:Number";
  } else {
    range = "schema:Text";
  }
  return range === "schema:Text" && isValidIsoDate(value)
    ? "schema:Date"
    : range;
}

async function inferMasp(crateSources, schemaSources = [], options = {}) {
  const { mode = "schema", license, config, schemaContext = {} } = options;
  if (!["schema", "profile"].includes(mode)) {
    throw new Error(`Unknown inference mode: ${mode}`);
  }
  if (!Array.isArray(crateSources) || crateSources.length === 0) {
    throw new Error("Provide at least one crate with --input or inputCrates in --config.");
  }
  validateInferenceConfig(config);
  if (mode !== "profile" && config?.noSubclassesFor !== undefined) {
    throw new Error("'noSubclassesFor' can only be used with profile inference.");
  }
  if (mode !== "profile" && config?.collapse !== undefined) {
    throw new Error("'collapse' can only be used with profile inference.");
  }
  const crates = await Promise.all(
    crateSources.map((source) => readCratePath(source, schemaContext))
  );
  const vocabularies = await Promise.all(schemaSources.map((schema) =>
    typeof schema === "string"
      ? readCratePath(schema)
      : readCratePath(schema.source, schema.context)
  ));
  const allIncludedSchemaEntities = new Map();
  const importedSchemaClasses = new Map();
  const importedSchemaProperties = new Map();
  for (const [schemaIndex, schemaCrate] of vocabularies.entries()) {
    if (schemaSources[schemaIndex]?.includeAll !== true) continue;
    for (const entity of includeAllSchemaEntities(schemaCrate)) {
      allIncludedSchemaEntities.set(entity["@id"], entity);
      if (isRdfPropertyEntity(entity, schemaCrate)) {
        importedSchemaProperties.set(entity["@id"], {
          entity,
          crate: schemaCrate,
        });
      }
      if (isRdfsClassEntity(entity, schemaCrate)) {
        importedSchemaClasses.set(entity["@id"], {
          entity,
          crate: schemaCrate,
        });
      }
    }
  }
  const vocabulary = new Map();
  for (const crate of vocabularies) {
    for (const entity of crateGraph(crate)) {
      if (entity["@id"]) {
        vocabulary.set(expandId(entity["@id"], crate), { entity, crate });
      }
    }
  }
  const itemLists = itemListIndex(vocabulary);

  const entityRecords = [];
  const entitiesByCrate = new Map();
  for (const [crateIndex, crate] of crates.entries()) {
    const entitiesById = new Map();
    const metadataDescriptorId = crate.descriptor?.["@id"];
    for (const entity of rawCrateGraph(crate)) {
      if (!entity["@id"] || entity["@id"] === metadataDescriptorId) continue;
      const id = expandId(entity["@id"], crate);
      const record = { entity, id, crate, crateIndex };
      entityRecords.push(record);
      entitiesById.set(id, record);
    }
    entitiesByCrate.set(crateIndex, entitiesById);
  }

  const classRecords = new Map();
  for (const record of entityRecords) {
    const types = asArray(record.entity["@type"])
      .map((type) => expandTerm(type, record.crate))
      .filter(Boolean);
    if (types.length === 0) continue;
    record.types = [...new Set(types)].sort();
    if (record.types.includes("rdfs:Class") ||
        record.types.includes("rdf:Property") ||
        record.types.includes(`${DEFAULT_PREFIXES.rdfs}Class`) ||
        record.types.includes(`${DEFAULT_PREFIXES.rdf}Property`)) continue;
    record.classKey = stableKey(record.types);
    if (!classRecords.has(record.classKey)) {
      classRecords.set(record.classKey, {
        types: record.types,
      });
    }
    record.propertyIds = [...new Set(
      Object.keys(record.entity)
        .filter((property) => !property.startsWith("@"))
        .map((property) => expandTerm(property, record.crate))
        .filter((property) => !property.startsWith("@"))
    )].sort();
  }
  assignClassRecordIds(classRecords);

  const observedPropertyIds = new Set(
    entityRecords.flatMap((record) => record.propertyIds || [])
  );
  const configuredItemListProperties = resolveConfiguredItemListProperties(
    config,
    crates,
    vocabularies,
    observedPropertyIds
  );
  const configuredItemListRanges = new Map();
  for (const propertyId of configuredItemListProperties) {
    const ranges = schemaPropertyRanges(propertyId, vocabulary)
      .filter((range) => itemLists.byId.has(range));
    if (ranges.length === 0) {
      throw new Error(
        `Configured itemLists property "${propertyId}" has no ItemList range in the supplied schemas.`
      );
    }
    configuredItemListRanges.set(propertyId, ranges);
  }

  const noSubclassesFor = mode === "profile"
    ? resolveNoSubclassTypes(config, crates, vocabularies, classRecords)
    : new Set();
  const profileVariants = new Map();
  if (mode === "profile") {
    for (const record of entityRecords) {
      if (!record.classKey) continue;
      const variantKey = stableProfileKey(record.classKey, record.propertyIds);
      record.profileVariantKey = variantKey;
      if (!profileVariants.has(variantKey)) {
        profileVariants.set(variantKey, {
          key: variantKey,
          baseKey: record.classKey,
          id: profileClassId(record.types, record.propertyIds),
          properties: record.propertyIds,
        });
      }
    }
    const splittableVariants = [...profileVariants.values()].filter((variant) =>
      !classRecords.get(variant.baseKey).types.some((type) => noSubclassesFor.has(type))
    );
    const variantIds = assignReadableIds(
      splittableVariants,
      (variant) => profileClassId(
        classRecords.get(variant.baseKey).types,
        variant.properties
      ),
      (variant) => profileClassIdWithNamespaces(
        classRecords.get(variant.baseKey).types,
        variant.properties
      ),
      (variant) => variant.key,
      new Set([...classRecords.values()].map((record) => record.id))
    );
    splittableVariants.forEach((variant, index) => {
      variant.id = variantIds[index];
    });
  }
  const effectiveProfileVariants = mode === "profile"
    ? applyProfileCollapse(
      profileVariants,
      classRecords,
      config?.collapse ?? [],
      noSubclassesFor
    )
    : { variants: new Map(), sourceVariantIds: new Map(), sourceVariants: new Map() };

  const properties = new Map();
  const includedItemListIds = new Set();
  for (const record of entityRecords) {
    if (!record.classKey) continue;
    for (const [rawProperty, rawValue] of Object.entries(record.entity)) {
      if (rawProperty.startsWith("@")) continue;
      const propertyId = expandTerm(rawProperty, record.crate);
      if (propertyId.startsWith("@")) continue;
      let property = properties.get(propertyId);
      if (!property) {
        property = { domains: new Set(), ranges: new Set(), rangesByDomain: new Map() };
        properties.set(propertyId, property);
      }
      const domainKey = mode === "profile" ? record.profileVariantKey : record.classKey;
      property.domains.add(domainKey);
      if (!property.rangesByDomain.has(domainKey)) {
        property.rangesByDomain.set(domainKey, new Set());
      }
      const addRange = (range) => {
        if (!range) return;
        property.ranges.add(range);
        property.rangesByDomain.get(domainKey).add(range);
      };

      const configuredRanges = configuredItemListRanges.get(propertyId) || [];
      for (const range of configuredRanges) {
        addRange(range);
        includedItemListIds.add(range);
      }

      for (const value of asArray(rawValue)) {
        if (configuredRanges.length > 0) continue;
        if (value && typeof value === "object" && "@value" in value) {
          addRange(literalRange(value["@value"], record.crate, value));
        } else if (value && typeof value === "object" && value["@id"]) {
          const targetId = expandId(value["@id"], record.crate);
          if (itemLists.byId.has(targetId)) {
            addRange(targetId);
            includedItemListIds.add(targetId);
            continue;
          }
          const schemaListRanges = schemaPropertyRanges(propertyId, vocabulary)
            .filter((range) => itemLists.byId.has(range));
          const matchingListRanges = schemaListRanges.filter((range) =>
            itemLists.byElement.get(targetId)?.has(range)
          );
          if (matchingListRanges.length > 0) {
            for (const range of matchingListRanges) {
              addRange(range);
              includedItemListIds.add(range);
            }
            continue;
          }
          const target = entitiesByCrate.get(record.crateIndex)?.get(targetId);
          if (target?.classKey) {
            if (mode === "profile") {
              const targetVariant = effectiveProfileVariants.sourceVariantIds.get(
                target.profileVariantKey
              );
              addRange(targetVariant);
            } else {
              addRange(classRecords.get(target.classKey).id);
            }
          } else {
            const schemaClass = vocabulary.get(targetId);
            if (schemaClass && isSchemaClass(schemaClass.entity, schemaClass.crate)) {
              addRange(targetId);
            } else {
              const knownRanges = schemaPropertyRanges(propertyId, vocabulary);
              for (const range of knownRanges) {
                addRange(range);
                if (itemLists.byId.has(range)) includedItemListIds.add(range);
              }
              if (knownRanges.length === 0) addRange("schema:Thing");
            }
          }
        } else if (value && typeof value === "object") {
          continue;
        } else {
          addRange(literalRange(value, record.crate));
        }
      }
    }
  }

  const classEntities = [...classRecords.values()].map(({ id, types }) => {
    const names = types.map((type) => labelFor(type, vocabulary));
    const description = descriptionsFor(types, vocabulary);
    return {
      "@id": id,
      "@type": "rdfs:Class",
      "rdfs:label": names.join(" + "),
      name: names.join(" + "),
      "prov:specializationOf": types.map((type) => ({ "@id": type })),
      ...(description ? { description } : {}),
    };
  });

  const profileClassIdsBySchemaClass = new Map();
  const observedSchemaClassTargets = [];
  const unobservedSchemaClasses = [];
  if (mode === "profile") {
    for (const [sourceId, schemaClass] of importedSchemaClasses) {
      const specializedClasses = classEntities.filter((entity) => {
        const specializedTypes = asArray(entity["prov:specializationOf"])
          .map((type) => typeof type === "string" ? type : type?.["@id"])
          .filter(Boolean);
        return specializedTypes.includes(sourceId);
      });
      const observedClass = specializedClasses.find((entity) =>
        entity["prov:specializationOf"].length === 1
      ) || (specializedClasses.length === 1 ? specializedClasses[0] : undefined);
      if (observedClass) {
        profileClassIdsBySchemaClass.set(sourceId, observedClass["@id"]);
        observedSchemaClassTargets.push([observedClass, schemaClass]);
        continue;
      }

      const name = labelFor(sourceId, vocabulary);
      const description = descriptionsFor([sourceId], vocabulary);
      unobservedSchemaClasses.push({
        ...profileSchemaClassMetadata(schemaClass.entity, schemaClass.crate),
        "@id": classId([sourceId]),
        "@type": "rdfs:Class",
        "rdfs:label": name,
        name,
        "prov:specializationOf": [{ "@id": sourceId }],
        ...(description ? { description } : {}),
      });
    }
    const unobservedClassIds = assignReadableIds(
      unobservedSchemaClasses,
      (entity) => entity["@id"],
      (entity) => classIdWithNamespaces([
        entity["prov:specializationOf"][0]["@id"],
      ]),
      (entity) => entity["prov:specializationOf"][0]["@id"],
      new Set(classEntities.map((entity) => entity["@id"]))
    );
    unobservedSchemaClasses.forEach((entity, index) => {
      entity["@id"] = unobservedClassIds[index];
      profileClassIdsBySchemaClass.set(
        entity["prov:specializationOf"][0]["@id"],
        entity["@id"]
      );
    });
    for (const [entity, schemaClass] of observedSchemaClassTargets) {
      Object.assign(
        entity,
        remapSchemaClassReferences(
          profileSchemaClassMetadata(schemaClass.entity, schemaClass.crate),
          profileClassIdsBySchemaClass
        )
      );
    }
    for (const entity of unobservedSchemaClasses) {
      Object.assign(
        entity,
        remapSchemaClassReferences(entity, profileClassIdsBySchemaClass)
      );
    }
    classEntities.push(...unobservedSchemaClasses);
  }

  const profileClassEntities = mode === "profile"
    ? [...effectiveProfileVariants.variants.values()]
      .filter((variant) => variant.id !== classRecords.get(variant.baseKey).id)
      .map((variant) => {
        const base = classRecords.get(variant.baseKey);
        const baseName = base.types.map((type) => labelFor(type, vocabulary)).join(" + ");
        const propertyNames = variant.properties.map((property) => labelFor(property, vocabulary));
        const name = propertyNames.length
          ? `${baseName} (${propertyNames.join(", ")})`
          : `${baseName} (no properties)`;
        const description = descriptionsFor(base.types, vocabulary);
        return {
          "@id": variant.id,
          "@type": "rdfs:Class",
          "rdfs:label": name,
          name,
          "rdfs:subClassOf": [{ "@id": base.id }],
          ...(description ? { description } : {}),
        };
      })
    : [];
  const profileClassNames = new Map(
    [...classEntities, ...profileClassEntities]
      .map((entity) => [entity["@id"], entity.name])
  );

  const propertyEntities = [];
  for (const [sourceId, property] of properties.entries()) {
    const description = descriptionFor(sourceId, vocabulary);
    const propertyBase = {
      "@type": "rdf:Property",
      "rdfs:label": localName(sourceId),
      name: labelFor(sourceId, vocabulary),
      "prov:specializationOf": { "@id": sourceId },
      ...(description ? { description } : {}),
    };
    if (mode === "profile") {
      const domains = new Map();
      for (const key of property.domains) {
        const variant = effectiveProfileVariants.sourceVariants.get(key);
        if (variant) domains.set(variant.id, variant);
      }
      for (const [domainId, variant] of domains) {
        const className = profileClassNames.get(domainId);
        if (!className) {
          throw new Error(`Missing inferred profile class label for ${domainId}.`);
        }
        const ranges = new Set();
        for (const [sourceKey, domainRanges] of property.rangesByDomain) {
          if (effectiveProfileVariants.sourceVariants.get(sourceKey)?.id === domainId) {
            for (const range of domainRanges) ranges.add(range);
          }
        }
        propertyEntities.push({
          ...propertyBase,
          "@id": profilePropertyEntityId(sourceId, domainId),
          "rdfs:label": `${propertyBase["rdfs:label"]} (${className})`,
          name: `${propertyBase.name} (${className})`,
          domainIncludes: [{ "@id": domainId }],
          ...(ranges.size > 0
            ? { rangeIncludes: [...ranges].sort().map((range) => ({ "@id": range })) }
            : {}),
          ...(variant.requiredProperties.has(sourceId) ? { "sh:minCount": 1 } : {}),
        });
      }
    } else {
      const ranges = [...property.ranges].sort();
      propertyEntities.push({
        ...propertyBase,
        "@id": propertyEntityId(sourceId),
        domainIncludes: [...property.domains]
          .map((key) => ({ "@id": classRecords.get(key).id }))
          .sort((a, b) => a["@id"].localeCompare(b["@id"])),
        ...(ranges.length > 0
          ? { rangeIncludes: ranges.map((range) => ({ "@id": range })) }
          : {}),
      });
    }
  }

  if (mode === "profile") {
    const observedSchemaProperties = new Set();
    for (const propertyEntity of propertyEntities) {
      const sourceId = propertyEntity["prov:specializationOf"]?.["@id"];
      const schemaProperty = importedSchemaProperties.get(sourceId);
      if (!schemaProperty) continue;
      observedSchemaProperties.add(sourceId);
      Object.assign(
        propertyEntity,
        remapSchemaClassReferences(
          profileSchemaPropertyMetadata(schemaProperty.entity, schemaProperty.crate, true),
          profileClassIdsBySchemaClass
        )
      );
    }
    for (const [sourceId, schemaProperty] of importedSchemaProperties) {
      if (observedSchemaProperties.has(sourceId)) continue;
      const domainIds = asArray(
        schemaEntityProperty(schemaProperty.entity, "domainIncludes", schemaProperty.crate)
      )
        .map((domain) => {
          const domainId = typeof domain === "string" ? domain : domain?.["@id"];
          return domainId ? expandTerm(domainId, schemaProperty.crate) : undefined;
        })
        .filter(Boolean);
      const domainLabels = [...new Set(
        domainIds.map((domainId) => labelFor(domainId, vocabulary))
      )].sort();
      const domainName = domainLabels.join(" + ");
      const propertyName = labelFor(sourceId, vocabulary);
      propertyEntities.push({
        ...remapSchemaClassReferences(
          profileSchemaPropertyMetadata(
            schemaProperty.entity,
            schemaProperty.crate,
            false
          ),
          profileClassIdsBySchemaClass
        ),
        "@id": profileSchemaPropertyId(sourceId, domainIds),
        "@type": schemaProperty.entity["@type"],
        "rdfs:label": domainName
          ? `${localName(sourceId)} (${domainName})`
          : localName(sourceId),
        name: domainName ? `${propertyName} (${domainName})` : propertyName,
        "prov:specializationOf": { "@id": sourceId },
      });
    }
  }

  const propertyIds = assignReadableIds(
    propertyEntities,
    (entity) => entity["@id"],
    (entity) => propertyEntityIdWithNamespace(
      entity,
      mode === "profile"
    ),
    (entity) => [
      entity["prov:specializationOf"]["@id"],
      ...asArray(entity.domainIncludes).map((domain) => domain["@id"]).sort(),
    ].join("\0"),
    new Set([...classEntities, ...profileClassEntities].map((entity) => entity["@id"]))
  );
  propertyEntities.forEach((entity, index) => {
    entity["@id"] = propertyIds[index];
  });

  const itemListEntities = [...includedItemListIds]
    .sort()
    .map((id) =>
      mode === "profile"
        ? remapSchemaClassReferences(
          itemListEntityForOutput(itemLists.byId.get(id)),
          profileClassIdsBySchemaClass
        )
        : itemListEntityForOutput(itemLists.byId.get(id))
    );
  const generated = [
    ...classEntities,
    ...profileClassEntities,
    ...propertyEntities,
    ...itemListEntities,
  ];
  const generatedIds = new Set(generated.map((entity) => entity["@id"]));
  const generatedItemListIds = new Set(
    generated
      .filter((entity) => entity["@type"] === "ItemList")
      .map((entity) => entity["@id"])
  );
  const includedSchemaEntities = new Map();
  for (const entity of allIncludedSchemaEntities.values()) {
    if (
      mode === "profile" &&
      (importedSchemaProperties.has(entity["@id"]) ||
        importedSchemaClasses.has(entity["@id"]))
    ) {
      continue;
    }
    const outputEntity = mode === "profile"
      ? remapSchemaClassReferences(entity, profileClassIdsBySchemaClass)
      : entity;
    const importedItemList = asArray(entity["@type"]).some((type) =>
      type === "http://schema.org/ItemList" ||
      type === "https://schema.org/ItemList"
    );
    if (!generatedIds.has(entity["@id"]) ||
        (importedItemList && generatedItemListIds.has(entity["@id"]))) {
      includedSchemaEntities.set(entity["@id"], outputEntity);
    }
  }
  const importedItemListIds = new Set(
    [...includedSchemaEntities.values()]
      .filter((entity) =>
        asArray(entity["@type"]).includes("http://schema.org/ItemList") ||
        asArray(entity["@type"]).includes("https://schema.org/ItemList")
      )
      .map((entity) => entity["@id"])
  );
  for (let index = generated.length - 1; index >= 0; index--) {
    const entity = generated[index];
    if (entity["@type"] === "ItemList" && importedItemListIds.has(entity["@id"])) {
      generated.splice(index, 1);
    }
  }
  generated.push(...includedSchemaEntities.values());
  const outputCrate = new ROCrate();
  outputCrate.addContext({
    schema: "http://schema.org/",
    rdf: DEFAULT_PREFIXES.rdf,
    rdfs: DEFAULT_PREFIXES.rdfs,
    prov: "http://www.w3.org/ns/prov#",
    ...(mode === "profile" ? { sh: "http://www.w3.org/ns/shacl#" } : {}),
  });
  outputCrate.rootDataset["@type"] = mode === "profile"
    ? ["Dataset", "http://www.w3.org/ns/dx/prof/Profile"]
    : "Dataset";
  outputCrate.rootDataset.name = mode === "profile"
    ? "Inferred MASP Profile"
    : "Inferred MASP Schema";
  outputCrate.rootDataset.description = mode === "profile"
    ? "A profile inferred from one or more RO-Crates."
    : "A schema inferred from one or more RO-Crates.";
  outputCrate.rootDataset.datePublished = new Date().toISOString().slice(0, 10);
  outputCrate.rootDataset.license = license || "TODO: choose a licence";
  outputCrate.rootDataset.hasResource = [{ "@id": "#hasSpecializedSchema" }];
  if (mode === "profile") {
    outputCrate.rootDataset.version = "0.1";
    outputCrate.rootDataset.isProfileOf = [{ "@id": "https://w3id.org/ro/crate/1.2" }];
    outputCrate.rootDataset.conformsTo = [{
      "@id": "https://language-research-technology.github.io/ro-crate-masp/",
    }];
  }
  outputCrate.addEntity({
    "@id": "#hasSpecializedSchema",
    "@type": "ResourceDescriptor",
    name: mode === "profile" ? "Inferred Profile Terms" : "Inferred Schema Terms",
    hasRole: { "@id": "http://www.w3.org/ns/dx/prof/role/schema" },
    hasPart: generated.map((entity) => ({ "@id": entity["@id"] })),
  });
  for (const entity of generated) outputCrate.addEntity(entity);
  return { crate: outputCrate.toJSON() };
}

function validateInferenceConfig(config) {
  if (config === undefined) return;
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Inference config must be a JSON object.");
  }
  const unexpectedKeys = Object.keys(config).filter((key) =>
    !["collapse", "inputCrates", "itemLists", "noSubclassesFor", "schemas"].includes(key)
  );
  if (unexpectedKeys.length > 0) {
    throw new Error(`Unknown inference config key: ${unexpectedKeys[0]}`);
  }
  if (config.inputCrates !== undefined &&
      (!Array.isArray(config.inputCrates) ||
        config.inputCrates.some((source) => typeof source !== "string" || !source.trim()))) {
    throw new Error("'inputCrates' must be an array of non-empty crate paths or URLs.");
  }
  if (config.itemLists !== undefined &&
      (!Array.isArray(config.itemLists) ||
        config.itemLists.some((property) => typeof property !== "string" || !property.trim()))) {
    throw new Error("'itemLists' must be an array of non-empty property names or IRIs.");
  }
  if (config.schemas !== undefined && !Array.isArray(config.schemas)) {
    throw new Error("'schemas' must be an array of schema source objects.");
  }
  for (const [index, schema] of (config.schemas || []).entries()) {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
      throw new Error(`Schema config entry ${index + 1} must be an object.`);
    }
    const unexpectedSchemaKeys = Object.keys(schema).filter((key) =>
      !["source", "prefix", "namespace", "includeAll"].includes(key)
    );
    if (unexpectedSchemaKeys.length > 0) {
      throw new Error(
        `Unknown key "${unexpectedSchemaKeys[0]}" in schema config entry ${index + 1}.`
      );
    }
    if (typeof schema.source !== "string" || !schema.source.trim()) {
      throw new Error(`Schema config entry ${index + 1} requires a source path or URL.`);
    }
    if ((schema.prefix === undefined) !== (schema.namespace === undefined)) {
      throw new Error(
        `Schema config entry ${index + 1} must provide both prefix and namespace, or neither.`
      );
    }
    if (schema.prefix !== undefined &&
        (typeof schema.prefix !== "string" ||
          !/^[A-Za-z][A-Za-z0-9._-]*$/.test(schema.prefix))) {
      throw new Error(`Schema config entry ${index + 1} has an invalid prefix.`);
    }
    if (schema.namespace !== undefined &&
        (typeof schema.namespace !== "string" || !schema.namespace.trim())) {
      throw new Error(`Schema config entry ${index + 1} has an invalid namespace.`);
    }
    if (schema.includeAll !== undefined && typeof schema.includeAll !== "boolean") {
      throw new Error(`Schema config entry ${index + 1} has an invalid includeAll value; expected a boolean.`);
    }
  }
  if (config.noSubclassesFor !== undefined &&
      (!Array.isArray(config.noSubclassesFor) ||
        config.noSubclassesFor.some((type) => typeof type !== "string" || !type.trim()))) {
    throw new Error("'noSubclassesFor' must be an array of non-empty type names or IRIs.");
  }
  if (config.collapse !== undefined &&
      (!Array.isArray(config.collapse) ||
        config.collapse.some((group) =>
          !Array.isArray(group) ||
          group.length < 2 ||
          group.some((id) => typeof id !== "string" || !id.trim())
        ))) {
    throw new Error("'collapse' must be an array of groups, each containing at least two profile subclass IDs.");
  }
}

function resolveConfigInputCrates(config, configPath) {
  return (config?.inputCrates || []).map((source) =>
    /^https?:\/\//i.test(source)
      ? source
      : path.resolve(path.dirname(path.resolve(configPath)), source)
  );
}

function resolveConfigSchemaSources(config, configPath) {
  const sources = [];
  const context = {};
  const configuredPrefixes = new Map();
  for (const schema of config?.schemas || []) {
    let source = schema.source;
    if (!/^https?:\/\//i.test(source)) {
      source = path.resolve(path.dirname(path.resolve(configPath)), source);
    }
    const schemaContext = {};
    if (schema.prefix !== undefined) {
      const existingNamespace = configuredPrefixes.get(schema.prefix);
      if (existingNamespace && existingNamespace !== schema.namespace) {
        throw new Error(
          `Schema prefix "${schema.prefix}" is configured with more than one namespace.`
        );
      }
      configuredPrefixes.set(schema.prefix, schema.namespace);
      context[schema.prefix] = schema.namespace;
      schemaContext[schema.prefix] = schema.namespace;
    }
    sources.push({
      source,
      context: schemaContext,
      includeAll: schema.includeAll ?? false,
    });
  }
  return { sources, context };
}

function resolveNoSubclassTypes(config, crates, vocabularies, classRecords) {
  if (config?.noSubclassesFor === undefined) return new Set();
  const availableTypes = new Set([...classRecords.values()].flatMap(({ types }) => types));
  return new Set(config.noSubclassesFor.map((type) =>
    resolveNoSubclassType(type, crates, vocabularies, availableTypes)
  ));
}

function resolveConfiguredItemListProperties(config, crates, vocabularies, availableProperties) {
  if (config?.itemLists === undefined) return new Set();
  return new Set(config.itemLists.map((property) =>
    resolveConfiguredItemListProperty(property, crates, vocabularies, availableProperties)
  ));
}

function resolveConfiguredItemListProperty(property, crates, vocabularies, availableProperties) {
  if (availableProperties.has(property)) return property;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(property)) {
    throw new Error(
      `Configured itemLists property "${property}" does not occur in the input crates.`
    );
  }

  const candidates = new Set();
  for (const crate of [...crates, ...vocabularies]) {
    const expanded = expandTerm(property, crate);
    if (expanded !== property) candidates.add(expanded);
  }
  const separator = property.indexOf(":");
  if (separator > 0) {
    const namespace = DEFAULT_PREFIXES[property.slice(0, separator)];
    if (namespace) candidates.add(`${namespace}${property.slice(separator + 1)}`);
  }
  const matches = [...candidates].filter((candidate) => availableProperties.has(candidate));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `Configured itemLists property "${property}" is ambiguous; use a full IRI.`
    );
  }
  if (!property.includes(":")) {
    const localMatches = [...availableProperties].filter((candidate) =>
      localName(candidate) === property
    );
    if (localMatches.length === 1) return localMatches[0];
    if (localMatches.length > 1) {
      throw new Error(
        `Configured itemLists property "${property}" is ambiguous; use a full IRI.`
      );
    }
  }
  throw new Error(
    `Configured itemLists property "${property}" does not occur in the input crates.`
  );
}

function resolveNoSubclassType(type, crates, vocabularies, availableTypes) {
  if (availableTypes.has(type)) return type;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(type)) {
    throw new Error(`Configured noSubclassesFor type "${type}" does not occur in the input crates.`);
  }

  const candidates = new Set();
  for (const crate of [...crates, ...vocabularies]) {
    const expanded = expandTerm(type, crate);
    if (expanded !== type) candidates.add(expanded);
  }
  const separator = type.indexOf(":");
  if (separator > 0) {
    const namespace = DEFAULT_PREFIXES[type.slice(0, separator)];
    if (namespace) candidates.add(`${namespace}${type.slice(separator + 1)}`);
  }
  const matches = [...candidates].filter((candidate) => availableTypes.has(candidate));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`Configured noSubclassesFor type "${type}" is ambiguous; use a full IRI.`);
  }
  if (!type.includes(":")) {
    const localMatches = [...availableTypes].filter((candidate) => localName(candidate) === type);
    if (localMatches.length === 1) return localMatches[0];
    if (localMatches.length > 1) {
      throw new Error(`Configured noSubclassesFor type "${type}" is ambiguous; use a full IRI.`);
    }
  }
  throw new Error(`Configured noSubclassesFor type "${type}" does not occur in the input crates.`);
}

function applyProfileCollapse(variants, classRecords, collapseGroups, noSubclassesFor = new Set()) {
  const isSuppressed = (variant) =>
    classRecords.get(variant.baseKey).types.some((type) => noSubclassesFor.has(type));
  const eligibleVariants = [...variants.values()].filter((variant) => !isSuppressed(variant));
  const variantsById = new Map(eligibleVariants.map((variant) => [variant.id, variant]));
  const groupedIds = new Set();
  const groups = [];

  for (const [index, group] of collapseGroups.entries()) {
    const members = group.map((id) => {
      if (groupedIds.has(id)) {
        throw new Error(`Profile subclass ${id} appears more than once in collapse groups.`);
      }
      const variant = variantsById.get(id);
      if (!variant) {
        throw new Error(`Collapse group ${index + 1} refers to unknown profile subclass ${id}.`);
      }
      groupedIds.add(id);
      return variant;
    });
    if (new Set(members.map((variant) => variant.baseKey)).size !== 1) {
      throw new Error("Collapse groups can only contain subclasses of the same base class.");
    }
    groups.push(members);
  }

  const effectiveVariants = new Map();
  const sourceVariantIds = new Map();
  const sourceVariants = new Map();
  const groupedVariantKeys = new Set();
  const suppressedBaseKeys = new Set(
    [...variants.values()]
      .filter(isSuppressed)
      .map((variant) => variant.baseKey)
  );
  for (const baseKey of suppressedBaseKeys) {
    const members = [...variants.values()].filter((variant) => variant.baseKey === baseKey);
    const base = classRecords.get(baseKey);
    const properties = [...new Set(members.flatMap((member) => member.properties))].sort();
    const requiredProperties = new Set(
      members[0].properties.filter((property) =>
        members.every((member) => member.properties.includes(property))
      )
    );
    const effective = { key: baseKey, baseKey, id: base.id, properties, requiredProperties };
    for (const member of members) {
      sourceVariantIds.set(member.key, effective.id);
      sourceVariants.set(member.key, effective);
    }
  }
  for (const variant of eligibleVariants) {
    if (groupedVariantKeys.has(variant.key)) continue;
    const members = groups.find((group) => group.some((member) => member.key === variant.key))
      || [variant];
    members.forEach((member) => groupedVariantKeys.add(member.key));
    const properties = [...new Set(members.flatMap((member) => member.properties))].sort();
    const requiredProperties = new Set(
      members.length === 1
        ? members[0].properties
        : members[0].properties.filter((property) =>
          members.every((member) => member.properties.includes(property))
        )
    );
    const base = classRecords.get(variant.baseKey);
    const effectiveKey = stableProfileKey(variant.baseKey, properties);
    let effective = effectiveVariants.get(effectiveKey);
    if (!effective) {
      effective = {
        key: effectiveKey,
        baseKey: variant.baseKey,
        id: profileClassId(base.types, properties),
        properties,
        requiredProperties,
      };
      effectiveVariants.set(effectiveKey, effective);
    } else {
      for (const property of [...effective.requiredProperties]) {
        if (!requiredProperties.has(property)) effective.requiredProperties.delete(property);
      }
    }
    for (const member of members) {
      sourceVariantIds.set(member.key, effective.id);
      sourceVariants.set(member.key, effective);
    }
  }
  const effectiveItems = [...effectiveVariants.values()];
  const effectiveByBase = new Map();
  for (const variant of effectiveItems) {
    if (!effectiveByBase.has(variant.baseKey)) effectiveByBase.set(variant.baseKey, []);
    effectiveByBase.get(variant.baseKey).push(variant);
  }
  const subclassVariants = [];
  for (const [baseKey, baseVariants] of effectiveByBase) {
    if (baseVariants.length === 1) {
      baseVariants[0].id = classRecords.get(baseKey).id;
    } else {
      subclassVariants.push(...baseVariants);
    }
  }
  const effectiveIds = assignReadableIds(
    subclassVariants,
    (variant) => profileClassId(classRecords.get(variant.baseKey).types, variant.properties),
    (variant) => profileClassIdWithNamespaces(
      classRecords.get(variant.baseKey).types,
      variant.properties
    ),
    (variant) => variant.key,
    new Set([...classRecords.values()].map((record) => record.id))
  );
  subclassVariants.forEach((variant, index) => {
    variant.id = effectiveIds[index];
  });
  for (const [sourceKey, variant] of sourceVariants) {
    sourceVariantIds.set(sourceKey, variant.id);
  }
  return { variants: effectiveVariants, sourceVariantIds, sourceVariants };
}

async function inferSchema(crateSources, schemaSources = [], license) {
  const result = await inferMasp(crateSources, schemaSources, { mode: "schema", license });
  return result.crate;
}

async function inferProfile(crateSources, schemaSources = [], license, config) {
  return inferMasp(crateSources, schemaSources, {
    mode: "profile",
    license,
    config,
  });
}

function propertyEntityId(sourceId) {
  return `#property_${slugIdentifier(localName(sourceId))}`;
}

function profilePropertyEntityId(sourceId, domainId) {
  return `#profile_property_${slugIdentifier(localName(sourceId))}_${slugIdentifier(domainId)}`;
}

function profileSchemaPropertyId(sourceId, domainIds) {
  const domainSlug = [...new Set(domainIds.map((domainId) =>
    slugIdentifier(classId([domainId]))
  ))].sort().join("_");
  return `#profile_property_${slugIdentifier(localName(sourceId))}` +
    (domainSlug ? `_${domainSlug}` : "");
}

function propertyEntityIdWithNamespace(entity, profile) {
  const sourceId = entity["prov:specializationOf"]["@id"];
  const label = slugIdentifier(localName(sourceId));
  if (!profile) {
    return `#property_${label}_${iriNamespaceSlug(sourceId)}`;
  }
  const domainId = asArray(
    entity.domainIncludes || entity[`${DEFAULT_PREFIXES.schema}domainIncludes`]
  )[0]?.["@id"];
  return domainId?.startsWith("#")
    ? `#profile_property_${label}_${slugIdentifier(domainId)}_${iriNamespaceSlug(sourceId)}`
    : `#profile_property_${label}_${iriNamespaceSlug(sourceId)}`;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usage());
      return;
    }
    let config;
    let configPath;
    let schemaSources = [...options.schemas];
    let schemaContext = {};
    if (options.config) {
      configPath = path.resolve(options.config);
      config = JSON.parse(fs.readFileSync(configPath, "utf8"));
      validateInferenceConfig(config);
      const configuredSchemas = resolveConfigSchemaSources(config, configPath);
      schemaSources = [...schemaSources, ...configuredSchemas.sources];
      schemaContext = configuredSchemas.context;
    }
    const inputs = options.inputs.length > 0
      ? options.inputs
      : resolveConfigInputCrates(config, configPath);
    if (inputs.length === 0) {
      throw new Error("Provide at least one crate with --input or inputCrates in --config.");
    }
    const result = await inferMasp(inputs, schemaSources, {
      mode: options.mode,
      license: options.license,
      config,
      schemaContext,
    });
    const output = resolveOutput(options.output);
    fs.mkdirSync(output.directory, { recursive: true });
    fs.writeFileSync(output.metadata, `${JSON.stringify(result.crate, null, 2)}\n`, "utf8");
    const templateName = options.mode === "profile" ? "profile-text.md" : "schema-text.md";
    const templatePath = path.join(output.directory, templateName);
    if (!fs.existsSync(templatePath)) {
      fs.writeFileSync(templatePath, "${rules.all}\n${rules.allItemLists}\n", "utf8");
    }
    if (options.generateDocs) {
      execFileSync(
        process.execPath,
        [path.join(__dirname, "..", "generate-masp-docs.js"), output.metadata, templatePath],
        { stdio: "inherit" }
      );
    }
    console.log(`Inferred ${options.mode} written to: ${output.metadata}`);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    console.error(usage());
    process.exitCode = 1;
  }
}

function resolveOutput(outputPath) {
  const resolvedPath = path.resolve(outputPath);
  const isDirectory =
    fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isDirectory();
  const isMetadataFile = !isDirectory && path.extname(resolvedPath).toLowerCase() === ".json";
  return {
    directory: isMetadataFile ? path.dirname(resolvedPath) : resolvedPath,
    metadata: isMetadataFile
      ? resolvedPath
      : path.join(resolvedPath, "ro-crate-metadata.json"),
  };
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { inferMasp, inferProfile, inferSchema, parseArgs };
