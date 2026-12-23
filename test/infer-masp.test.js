const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("fs-extra");
const os = require("node:os");
const path = require("node:path");
const { ROCrate } = require("ro-crate");
const { parseArgs } = require("../scripts/infer-masp.js");

function writeCrateFixture(filePath, metadata) {
  const graph = metadata["@graph"];
  if (!graph.some((entity) => entity["@id"] === "./")) {
    graph.unshift({ "@id": "./", "@type": "Dataset" });
  }
  if (!graph.some((entity) => entity["@id"] === "ro-crate-metadata.json")) {
    graph.push({
      "@id": "ro-crate-metadata.json",
      "@type": "CreativeWork",
      about: { "@id": "./" },
      conformsTo: { "@id": "https://w3id.org/ro/crate/1.2" },
    });
  }
  fs.writeJsonSync(filePath, metadata);
}

describe("infer-masp", function () {
  this.timeout(60000);

  let tempDir;
  let metadataPath;
  let secondMetadataPath;
  let schemaPath;
  let secondSchemaPath;
  let outputPath;

  beforeEach(function () {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "infer-masp-test-"));
    const crateDir = path.join(tempDir, "crate");
    fs.ensureDirSync(crateDir);
    metadataPath = path.join(crateDir, "ro-crate-metadata.json");
    const secondCrateDir = path.join(tempDir, "second-crate");
    fs.ensureDirSync(secondCrateDir);
    secondMetadataPath = path.join(secondCrateDir, "ro-crate-metadata.json");
    schemaPath = path.join(tempDir, "schema.json");
    secondSchemaPath = path.join(tempDir, "schema-terms.json");
    outputPath = path.join(tempDir, "output", "ro-crate-metadata.json");

    writeCrateFixture(metadataPath, {
      "@context": [
        "https://w3id.org/ro/crate/1.2/context",
        { "@vocab": "http://schema.org/", schema: "http://schema.org/" },
      ],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        { "@id": "#person", "@type": "schema:Person", name: "Ada", age: 42 },
        { "@id": "#person-copy", "@type": "schema:Person", name: "Grace", age: 36 },
        {
          "@id": "#person-minimal",
          "@type": "schema:Person",
          name: "Bob",
          affiliation: "UQ",
        },
        {
          "@id": "#study",
          "@type": "schema:Study",
          relatedTo: { "@id": "#person" },
          knownReference: { "@id": "#missing-known-type" },
          unknownReference: { "@id": "#missing-unknown-type" },
        },
      ],
    });

    writeCrateFixture(secondMetadataPath, {
      "@context": [
        "https://w3id.org/ro/crate/1.2/context",
        { "@vocab": "http://schema.org/", schema: "http://schema.org/" },
      ],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        { "@id": "#person", "@type": "schema:Organization", name: "UQ" },
        {
          "@id": "#dataset-study",
          "@type": ["schema:Study", "schema:Dataset"],
          relatedTo: { "@id": "#person" },
        },
      ],
    });
    writeCrateFixture(schemaPath, {
      "@context": [{ "@vocab": "http://schema.org/", schema: "http://schema.org/" }],
      "@graph": [
        { "@id": "schema:Person", "@type": "rdfs:Class", name: "Person" },
        { "@id": "schema:Organization", "@type": "rdfs:Class", name: "Organization" },
        { "@id": "schema:Study", "@type": "rdfs:Class", name: "Study" },
        { "@id": "schema:Dataset", "@type": "rdfs:Class", name: "Dataset" },
        {
          "@id": "schema:knownReference",
          "@type": "rdf:Property",
          rangeIncludes: { "@id": "schema:Person" },
        },
      ],
    });
    writeCrateFixture(secondSchemaPath, {
      "@context": [{ "@vocab": "http://schema.org/", schema: "http://schema.org/" }],
      "@graph": [
        { "@id": "schema:relatedTo", "@type": "rdf:Property", name: "related to" },
      ],
    });

    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--input",
        crateDir,
        "--input",
        secondCrateDir,
        "--schema-input",
        schemaPath,
        "--schema-input",
        secondSchemaPath,
        "--output",
        outputPath,
      ],
      { stdio: "pipe" }
    );
  });

  afterEach(function () {
    fs.removeSync(tempDir);
  });

  it("uses a mode-specific default output directory", function () {
    assert.equal(
      parseArgs(["--schema"]).output,
      path.join(process.cwd(), "inferred-schema-crate", "ro-crate-metadata.json")
    );
    assert.equal(
      parseArgs(["--profile"]).output,
      path.join(process.cwd(), "inferred-profile-crate", "ro-crate-metadata.json")
    );
  });

  it("writes one inferred class for each unique type set and uses supplied schema labels", function () {
    const crate = fs.readJsonSync(outputPath);
    const loadedCrate = new ROCrate(crate, { link: true });
    const classes = crate["@graph"].filter((entity) => entity["@type"] === "rdfs:Class");
    const compositeStudy = classes.find((entity) =>
      ["http://schema.org/Dataset", "http://schema.org/Study"].every((typeId) =>
        entity["prov:specializationOf"]?.some((type) => type["@id"] === typeId)
      )
    );

    assert.ok(compositeStudy);
    assert.equal(compositeStudy.name, "Dataset + Study");
    assert.equal(
      classes.filter((entity) =>
        entity["prov:specializationOf"]?.some(
          (type) => type["@id"] === "http://schema.org/Study"
        ) && entity["prov:specializationOf"].length === 1
      ).length,
      1
    );
    assert.ok(classes.some((entity) => entity.name === "Person"));
    assert.equal(
      classes.find((entity) =>
        entity["prov:specializationOf"]?.some(
          (type) => type["@id"] === "http://schema.org/Person"
        ) && entity["prov:specializationOf"].length === 1
      )["@id"],
      "#class_Person"
    );
    assert.equal(loadedCrate.rootDataset.name, "Inferred MASP Schema");
  });

  it("unions observed property domains and class ranges", function () {
    const crate = fs.readJsonSync(outputPath);
    const relatedTo = crate["@graph"].find(
      (entity) => entity["@type"] === "rdf:Property" &&
        entity["prov:specializationOf"]?.["@id"] === "http://schema.org/relatedTo"
    );

    assert.ok(relatedTo);
    assert.equal(relatedTo["@id"], "#property_relatedTo");
    assert.equal(relatedTo.name, "related to");
    assert.equal(relatedTo.domainIncludes.length, 2);
    assert.equal(relatedTo.rangeIncludes.length, 2);
  });

  it("infers primitive property ranges", function () {
    const crate = fs.readJsonSync(outputPath);
    const age = crate["@graph"].find(
      (entity) => entity["@type"] === "rdf:Property" &&
        entity["prov:specializationOf"]?.["@id"] === "http://schema.org/age"
    );

    assert.ok(age);
    assert.equal(age.rangeIncludes[0]["@id"], "schema:Integer");
  });

  it("uses readable namespace slugs to disambiguate colliding class and property IDs", function () {
    const collisionPath = path.join(tempDir, "collisions.json");
    const collisionOutput = path.join(tempDir, "collision-output.json");
    writeCrateFixture(collisionPath, {
      "@context": ["https://w3id.org/ro/crate/1.2/context"],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        {
          "@id": "#first",
          "@type": "https://one.example/vocab#Person",
          "https://one.example/vocab#name": "Ada",
        },
        {
          "@id": "#second",
          "@type": "https://two.example/vocab#Person",
          "https://two.example/vocab#name": "Grace",
        },
      ],
    });
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--input",
        collisionPath,
        "--output",
        collisionOutput,
      ],
      { stdio: "pipe" }
    );

    const generated = fs.readJsonSync(collisionOutput)["@graph"];
    const personClasses = generated.filter((entity) =>
      entity["@type"] === "rdfs:Class" &&
      entity["prov:specializationOf"]?.some((type) =>
        type["@id"].endsWith("#Person")
      )
    );
    const nameProperties = generated.filter((entity) =>
      entity["@type"] === "rdf:Property" &&
      entity["prov:specializationOf"]?.["@id"].endsWith("#name")
    );

    assert.deepEqual(
      personClasses.map((entity) => entity["@id"]).sort(),
      [
        "#class_Person_Person_one_example_vocab",
        "#class_Person_Person_two_example_vocab",
      ]
    );
    assert.deepEqual(
      nameProperties.map((entity) => entity["@id"]).sort(),
      [
        "#property_name_one_example_vocab",
        "#property_name_two_example_vocab",
      ]
    );
  });

  it("preserves Unicode letters and diacritics in generated identifiers", function () {
    const unicodeInputPath = path.join(tempDir, "unicode-crate.json");
    const unicodeOutputPath = path.join(tempDir, "unicode-output.json");
    writeCrateFixture(unicodeInputPath, {
      "@context": ["https://w3id.org/ro/crate/1.2/context"],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        {
          "@id": "#record",
          "@type": "https://example.test/vocab#Bäpurru",
          "https://example.test/vocab#ḻäŋu": "value",
          "https://example.test/vocab#na\u0308me": "another value",
        },
      ],
    });

    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--input",
        unicodeInputPath,
        "--output",
        unicodeOutputPath,
      ],
      { stdio: "pipe" }
    );

    const generated = fs.readJsonSync(unicodeOutputPath)["@graph"];
    assert.ok(generated.some((entity) => entity["@id"] === "#class_Bäpurru"));
    assert.ok(generated.some((entity) => entity["@id"] === "#property_ḻäŋu"));
    assert.ok(generated.some((entity) => entity["@id"] === "#property_na\u0308me"));
  });

  it("infers valid ISO calendar date strings as schema:Date in both modes", function () {
    const dateCratePath = path.join(tempDir, "date-crate.json");
    writeCrateFixture(dateCratePath, {
      "@context": [
        "https://w3id.org/ro/crate/1.2/context",
        {
          "@vocab": "http://schema.org/",
          schema: "http://schema.org/",
          xsd: "http://www.w3.org/2001/XMLSchema#",
        },
      ],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        {
          "@id": "#date-record",
          "@type": "schema:Thing",
          plainDate: "2024-02-29",
          typedStringDate: { "@value": "2024-02-29", "@type": "xsd:string" },
          invalidDate: "2025-02-29",
          invalidFormat: "2024-2-29",
          ordinaryText: "not a date",
          dateTimeText: "2024-02-29T12:30:00Z",
          mixedValue: "2024-02-29",
          typedDateTime: {
            "@value": "2024-02-29T12:30:00Z",
            "@type": "xsd:dateTime",
          },
        },
        {
          "@id": "#other-date-record",
          "@type": "schema:Thing",
          mixedValue: "a plain text value",
        },
      ],
    });
    const expectedRanges = {
      plainDate: "schema:Date",
      typedStringDate: "schema:Date",
      invalidDate: "schema:Text",
      invalidFormat: "schema:Text",
      ordinaryText: "schema:Text",
      dateTimeText: "schema:Text",
      typedDateTime: "schema:DateTime",
    };

    for (const mode of ["--schema", "--profile"]) {
      const outputPath = path.join(tempDir, mode.slice(2), "ro-crate-metadata.json");
      execFileSync(
        process.execPath,
        [
          path.join(__dirname, "..", "scripts", "infer-masp.js"),
          mode,
          "--input",
          dateCratePath,
          "--output",
          outputPath,
        ],
        { stdio: "pipe" }
      );
      const graph = fs.readJsonSync(outputPath)["@graph"];

      for (const [propertyName, expectedRange] of Object.entries(expectedRanges)) {
        const property = graph.find((entity) =>
          entity["@type"] === "rdf:Property" &&
          entity["prov:specializationOf"]?.["@id"] === `http://schema.org/${propertyName}`
        );
        assert.ok(property, `${mode} should infer ${propertyName}`);
        assert.deepEqual(property.rangeIncludes, [{ "@id": expectedRange }]);
      }
      const mixedValueRanges = new Set(
        graph
          .filter((entity) =>
            entity["@type"] === "rdf:Property" &&
            entity["prov:specializationOf"]?.["@id"] === "http://schema.org/mixedValue"
          )
          .flatMap((entity) => entity.rangeIncludes.map((range) => range["@id"]))
      );
      assert.deepEqual([...mixedValueRanges].sort(), ["schema:Date", "schema:Text"]);
    }
  });

  it("uses a schema range for an absent entity and Thing when no range is known", function () {
    const graph = fs.readJsonSync(outputPath)["@graph"];
    const knownReference = graph.find(
      (entity) => entity["@type"] === "rdf:Property" &&
        entity["prov:specializationOf"]?.["@id"] === "http://schema.org/knownReference"
    );
    const unknownReference = graph.find(
      (entity) => entity["@type"] === "rdf:Property" &&
        entity["prov:specializationOf"]?.["@id"] === "http://schema.org/unknownReference"
    );

    assert.ok(knownReference);
    assert.ok(unknownReference);
    assert.equal(knownReference.rangeIncludes.length, 1);
    assert.ok([
      "http://schema.org/Person",
      "schema:Person",
      "Person",
    ].includes(knownReference.rangeIncludes[0]["@id"]));
    assert.ok([
      "http://schema.org/Thing",
      "schema:Thing",
      "Thing",
    ].includes(unknownReference.rangeIncludes[0]["@id"]));
  });

  it("loads configured schema sources relative to the config and copies descriptions", function () {
    const configDir = path.join(tempDir, "config");
    const schemaDir = path.join(configDir, "sources");
    fs.ensureDirSync(schemaDir);
    const inputPath = path.join(tempDir, "configured-schema-input.json");
    const sourcePath = path.join(schemaDir, "vocabulary.json");
    const overridePath = path.join(schemaDir, "override.json");
    const configPath = path.join(configDir, "infer-masp.json");
    const namespace = "https://example.test/vocab#";
    const schemaContext = [
      "https://w3id.org/ro/crate/1.2/context",
      {
        "@vocab": "http://schema.org/",
        custom: namespace,
        rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
        rdfs: "http://www.w3.org/2000/01/rdf-schema#",
      },
    ];
    writeCrateFixture(inputPath, {
      "@context": [
        "https://w3id.org/ro/crate/1.2/context",
        { "@vocab": "http://schema.org/" },
      ],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        {
          "@id": "#person",
          "@type": "custom:Person",
          "custom:name": "Ada",
        },
        {
          "@id": "#composite-person",
          "@type": ["custom:Human", "custom:Person"],
          "custom:name": "Grace",
        },
      ],
    });
    writeCrateFixture(sourcePath, {
      "@context": schemaContext,
      "@graph": [
        {
          "@id": "custom:Person",
          "@type": "rdfs:Class",
          description: "Initial person description.",
        },
        {
          "@id": "custom:Human",
          "@type": "rdfs:Class",
          description: "A human being.",
        },
        {
          "@id": "custom:name",
          "@type": "rdf:Property",
          "rdfs:comment": "A person's name.",
        },
      ],
    });
    writeCrateFixture(overridePath, {
      "@context": schemaContext,
      "@graph": [{
        "@id": "custom:Person",
        "@type": "rdfs:Class",
        description: "Preferred person description.",
      }],
    });
    fs.writeJsonSync(configPath, {
      schemas: [
        {
          prefix: "custom",
          namespace,
          source: "sources/override.json",
        },
      ],
    });

    for (const mode of ["--schema", "--profile"]) {
      const outputPath = path.join(tempDir, mode.slice(2), "ro-crate-metadata.json");
      execFileSync(
        process.execPath,
        [
          path.join(__dirname, "..", "scripts", "infer-masp.js"),
          mode,
          "--input",
          inputPath,
          "--schema-input",
          sourcePath,
          "--config",
          configPath,
          "--output",
          outputPath,
        ],
        { stdio: "pipe" }
      );

      const graph = fs.readJsonSync(outputPath)["@graph"];
      const personClasses = graph.filter((entity) =>
        entity["@type"] === "rdfs:Class" &&
        ((entity["prov:specializationOf"]?.length === 1 &&
          entity["prov:specializationOf"]?.some((type) =>
            type["@id"] === `${namespace}Person`
          )) || entity["rdfs:subClassOf"]?.some((parent) =>
          parent["@id"] === "#class_Person"
        ))
      );
      const compositePerson = graph.find((entity) =>
        entity["@type"] === "rdfs:Class" &&
        entity["prov:specializationOf"]?.length === 2 &&
        entity["prov:specializationOf"].some((type) => type["@id"] === `${namespace}Human`) &&
        entity["prov:specializationOf"].some((type) => type["@id"] === `${namespace}Person`)
      );
      const nameProperty = graph.find((entity) =>
        entity["@type"] === "rdf:Property" &&
        entity["prov:specializationOf"]?.["@id"] === `${namespace}name`
      );

      assert.equal(personClasses.length, 1);
      assert.ok(nameProperty);
      assert.ok(compositePerson);
      assert.ok(personClasses.every((entity) =>
        entity.description === "Preferred person description."
      ));
      assert.equal(
        compositePerson.description,
        "A human being.\n\nPreferred person description."
      );
      assert.equal(nameProperty.description, "A person's name.");
    }
  });

  it("includes declared schema terms and their support entities only when includeAll is true", function () {
    const configPath = path.join(tempDir, "include-all-config.json");
    const includeAllSchemaPath = path.join(tempDir, "include-all-schema.json");
    const selectiveSchemaPath = path.join(tempDir, "selective-schema.json");
    const schemaContext = {
      "@vocab": "http://schema.org/",
      rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
      rdfs: "http://www.w3.org/2000/01/rdf-schema#",
      included: "https://included.example/terms#",
      selective: "https://selective.example/terms#",
    };
    const schemaDescriptor = (prefix, property) => ({
      "@id": "#hasSpecializedSchema",
      "@type": "ResourceDescriptor",
      hasRole: { "@id": "http://www.w3.org/ns/dx/prof/role/schema" },
      hasPart: [{ "@id": `${prefix}:${property}` }],
    });
    writeCrateFixture(includeAllSchemaPath, {
      "@context": [schemaContext],
      "@graph": [
        schemaDescriptor("included", "unused"),
        {
          "@id": "included:unused",
          "@type": "rdf:Property",
          name: "Unused by input",
          domainIncludes: { "@id": "included:ExtraClass" },
          rangeIncludes: { "@id": "#extraChoices" },
          isPartOf: { "@id": "#hasSpecializedSchema" },
        },
        {
          "@id": "included:observed",
          "@type": "rdf:Property",
          name: "Observed",
          domainIncludes: { "@id": "included:ExtraClass" },
          rangeIncludes: { "@id": "schema:Text" },
          "included:sourcePropertyNote": "Keep property-specific metadata",
          isPartOf: { "@id": "#hasSpecializedSchema" },
        },
        {
          "@id": "included:ExtraClass",
          "@type": "rdfs:Class",
          name: "Extra class",
          "included:sourceClassNote": "Keep class-specific metadata",
          isPartOf: { "@id": "#hasSpecializedSchema" },
        },
        {
          "@id": "included:ChoiceType",
          "@type": "rdfs:Class",
          name: "Choice type",
          isPartOf: { "@id": "#hasSpecializedSchema" },
        },
        {
          "@id": "included:UnusedClass",
          "@type": "rdfs:Class",
          name: "Unused class",
          "rdfs:subClassOf": { "@id": "included:ExtraClass" },
          isPartOf: { "@id": "#hasSpecializedSchema" },
        },
        {
          "@id": "#extraChoices",
          "@type": "ItemList",
          name: "Extra choices",
          "included:sourceNote": "Keep schema-specific list metadata",
          itemListElement: [{ "@id": "included:Choice" }],
        },
        {
          "@id": "included:Choice",
          "@type": "included:ChoiceType",
          name: "Choice",
        },
      ],
    });
    writeCrateFixture(selectiveSchemaPath, {
      "@context": [schemaContext],
      "@graph": [
        schemaDescriptor("selective", "notImported"),
        {
          "@id": "selective:notImported",
          "@type": "rdf:Property",
          name: "Not imported",
          isPartOf: { "@id": "#hasSpecializedSchema" },
        },
      ],
    });
    fs.writeJsonSync(configPath, {
      schemas: [
        {
          prefix: "included",
          namespace: "https://included.example/terms#",
          source: "include-all-schema.json",
          includeAll: true,
        },
        {
          prefix: "selective",
          namespace: "https://selective.example/terms#",
          source: "selective-schema.json",
          includeAll: false,
        },
      ],
    });
    const includedTypeCratePath = path.join(tempDir, "included-type-crate.json");
    writeCrateFixture(includedTypeCratePath, {
      "@context": ["https://w3id.org/ro/crate/1.2/context"],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        {
          "@id": "#choice",
          "@type": "included:ChoiceType",
          name: "Choice instance",
        },
        {
          "@id": "#extra",
          "@type": "included:ExtraClass",
          "included:observed": "value",
        },
      ],
    });

    for (const mode of ["--schema", "--profile"]) {
      const outputPath = path.join(tempDir, `include-all-${mode.slice(2)}`, "ro-crate-metadata.json");
      execFileSync(
        process.execPath,
        [
          path.join(__dirname, "..", "scripts", "infer-masp.js"),
          mode,
          "--input",
          mode === "--profile" ? includedTypeCratePath : metadataPath,
          "--config",
          configPath,
          "--output",
          outputPath,
          ...(mode === "--profile" ? ["--generate-docs"] : []),
        ],
        { stdio: "pipe" }
      );

      const graph = fs.readJsonSync(outputPath)["@graph"];
      const includedIds = new Set(graph.map((entity) => entity["@id"]));
      const outputDescriptor = graph.find((entity) => entity["@id"] === "#hasSpecializedSchema");

      for (const id of ["#extraChoices", "https://included.example/terms#Choice"]) {
        assert.ok(includedIds.has(id), `${id} should be included`);
        assert.ok(outputDescriptor.hasPart.some((part) => part["@id"] === id));
      }
      const sourceClassIds = [
        "https://included.example/terms#ExtraClass",
        "https://included.example/terms#ChoiceType",
        "https://included.example/terms#UnusedClass",
      ];
      const profileClassIds = [
        "#class_ExtraClass",
        "#class_ChoiceType",
        "#class_UnusedClass",
      ];
      for (const [index, sourceId] of sourceClassIds.entries()) {
        const outputId = mode === "--profile" ? profileClassIds[index] : sourceId;
        assert.ok(includedIds.has(outputId), `${outputId} should be included`);
        assert.ok(outputDescriptor.hasPart.some((part) => part["@id"] === outputId));
        if (mode === "--profile") {
          assert.ok(!includedIds.has(sourceId), `${sourceId} should not be imported directly`);
          const profileClass = graph.find((entity) => entity["@id"] === outputId);
          assert.ok(
            profileClass["prov:specializationOf"]?.some((type) => type["@id"] === sourceId)
          );
          if (sourceId === sourceClassIds[0]) {
            assert.equal(
              profileClass["https://included.example/terms#sourceClassNote"],
              "Keep class-specific metadata"
            );
          }
        }
      }
      assert.equal(
        graph.find((entity) =>
          entity["@id"] === (mode === "--profile" ? "#class_UnusedClass" : sourceClassIds[2])
        )["http://www.w3.org/2000/01/rdf-schema#subClassOf"][0]["@id"],
        mode === "--profile" ? "#class_ExtraClass" : sourceClassIds[0]
      );
      assert.ok(!includedIds.has("https://selective.example/terms#notImported"));
      const sourcePropertyId = "https://included.example/terms#unused";
      const includedPropertyId = mode === "--profile"
        ? "#profile_property_unused_class_ExtraClass"
        : sourcePropertyId;
      assert.ok(includedIds.has(includedPropertyId));
      assert.ok(outputDescriptor.hasPart.some((part) => part["@id"] === includedPropertyId));
      const observedSourcePropertyId = "https://included.example/terms#observed";
      const observedProperty = graph.find(
        (entity) => mode === "--profile"
          ? entity["prov:specializationOf"]?.["@id"] === observedSourcePropertyId
          : entity["@id"] === observedSourcePropertyId
      );
      assert.ok(observedProperty);
      assert.ok(outputDescriptor.hasPart.some((part) => part["@id"] === observedProperty["@id"]));
      if (mode === "--profile") {
        assert.ok(!includedIds.has(sourcePropertyId));
        assert.ok(!includedIds.has(observedSourcePropertyId));
        assert.equal(
          graph.find((entity) =>
            entity["@id"] === "https://included.example/terms#Choice"
          )["@type"],
          "#class_ChoiceType"
        );
        assert.equal(
          observedProperty["https://included.example/terms#sourcePropertyNote"],
          "Keep property-specific metadata"
        );
      }
      if (mode === "--profile") {
        const inferredChoiceType = graph.find(
          (entity) => entity["@id"] === "#class_ChoiceType"
        );
        assert.ok(
          inferredChoiceType?.["prov:specializationOf"]?.some(
            (type) => type["@id"] === "https://included.example/terms#ChoiceType"
          )
        );
      }
      const importedProperty = graph.find((entity) =>
        entity["@id"] === includedPropertyId
      );
      if (mode === "--profile") {
        assert.equal(
          importedProperty["prov:specializationOf"]["@id"],
          sourcePropertyId
        );
        assert.equal(
          importedProperty["http://schema.org/name"],
          undefined
        );
        assert.equal(
          importedProperty.name,
          "Unused by input (Extra class)"
        );
        assert.equal(
          importedProperty["rdfs:label"],
          "unused (Extra class)"
        );
      }
      const importedRanges = importedProperty.rangeIncludes ??
        importedProperty["http://schema.org/rangeIncludes"];
      assert.equal(importedRanges[0]["@id"], "#extraChoices");
      if (mode === "--profile") {
        const importedDomains = importedProperty.domainIncludes ??
          importedProperty["http://schema.org/domainIncludes"];
        assert.equal(importedDomains[0]["@id"], "#class_ExtraClass");
      }
      const importedItemList = graph.find((entity) => entity["@id"] === "#extraChoices");
      assert.equal(
        importedItemList["https://included.example/terms#sourceNote"],
        "Keep schema-specific list metadata"
      );
      if (mode === "--profile") {
        const markdown = fs.readFileSync(
          path.join(path.dirname(outputPath), "profile-documentation.md"),
          "utf8"
        );
        const html = fs.readFileSync(
          path.join(path.dirname(outputPath), "index.html"),
          "utf8"
        );
        assert.match(markdown, /Item List: Extra choices/);
        assert.match(markdown, /Choice/);
        assert.match(markdown, /Property: Unused by input \(Extra class\)/);
        assert.match(markdown, /Class: Choice type/);
        assert.ok(markdown.includes("https://included.example/terms#ChoiceType"));
        assert.match(
          markdown,
          /title="#class_ChoiceType">Choice type<\/a>/
        );
        assert.match(html, /Item List: Extra choices/);
        assert.match(html, /Choice/);
        assert.match(html, /Property: Unused by input \(Extra class\)/);
        assert.match(html, /Class: Choice type/);
        assert.match(html, /Choice type<\/a>/);
      }
    }
  });

  it("defaults schema includeAll to false and rejects non-boolean values", function () {
    const configPath = path.join(tempDir, "include-all-validation.json");
    const script = path.join(__dirname, "..", "scripts", "infer-masp.js");
    fs.writeJsonSync(configPath, {
      schemas: [{ source: "schema.json" }],
    });
    const defaultFalse = spawnSync(
      process.execPath,
      [
        script,
        "--schema",
        "--input",
        metadataPath,
        "--config",
        configPath,
        "--output",
        path.join(tempDir, "include-all-default-false"),
      ],
      { encoding: "utf8" }
    );
    assert.equal(defaultFalse.status, 0, defaultFalse.stderr);
    assert.ok(!fs.readJsonSync(path.join(tempDir, "include-all-default-false", "ro-crate-metadata.json"))
      ["@graph"].some((entity) => entity["@id"] === "http://schema.org/knownReference"));

    fs.writeJsonSync(configPath, {
      schemas: [{ source: "schema.json", includeAll: "true" }],
    });
    const invalidBoolean = spawnSync(
      process.execPath,
      [
        script,
        "--schema",
        "--input",
        metadataPath,
        "--config",
        configPath,
      ],
      { encoding: "utf8" }
    );
    assert.equal(invalidBoolean.status, 1);
    assert.match(invalidBoolean.stderr, /invalid includeAll value; expected a boolean/);
  });

  it("uses schema ItemLists for configured and matching values without prefix false positives", function () {
    const namespace = "https://example.test/terms#";
    const inputPath = path.join(tempDir, "item-list-input.json");
    const schemaPath = path.join(tempDir, "item-list-schema.json");
    const schemaConfigPath = path.join(tempDir, "item-list-config.json");
    writeCrateFixture(inputPath, {
      "@context": [
        "https://w3id.org/ro/crate/1.2/context",
        { "@vocab": "http://schema.org/", schema: "http://schema.org/" },
      ],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        {
          "@id": "#material",
          "@type": "CreativeWork",
          "example:subject": { "@id": "example:Health" },
          "example:configuredOnly": { "@id": "example:OtherTerm" },
          "example:otherTerm": { "@id": "example:OtherTerm" },
        },
        { "@id": "example:Health", "@type": "example:Subject", name: "Health" },
        { "@id": "example:OtherTerm", "@type": "example:OtherType", name: "Other" },
      ],
    });
    writeCrateFixture(schemaPath, {
      "@context": [
        {
          "@vocab": "http://schema.org/",
          example: namespace,
          rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
        },
      ],
      "@graph": [
        {
          "@id": "example:subject",
          "@type": "rdf:Property",
          name: "Subject",
          rangeIncludes: { "@id": "#subjectInstances" },
        },
        {
          "@id": "example:configuredOnly",
          "@type": "rdf:Property",
          rangeIncludes: { "@id": "#subjectInstances" },
        },
        {
          "@id": "#subjectInstances",
          "@type": "ItemList",
          name: "Subject",
          description: "Allowed subject values.",
          itemListElement: [
            { "@id": "example:Health" },
            { "@id": "example:Education" },
            "Other subject",
          ],
        },
      ],
    });

    for (const configured of [false, true]) {
      fs.writeJsonSync(schemaConfigPath, {
        schemas: [{
          prefix: "example",
          namespace,
          source: "item-list-schema.json",
        }],
        ...(configured ? { itemLists: ["example:configuredOnly"] } : {}),
      });
      for (const mode of ["--schema", "--profile"]) {
        const outputPath = path.join(
          tempDir,
          `item-list-${configured ? "configured" : "automatic"}-${mode.slice(2)}`,
          "ro-crate-metadata.json"
        );
        execFileSync(
          process.execPath,
          [
            path.join(__dirname, "..", "scripts", "infer-masp.js"),
            mode,
            "--input",
            inputPath,
            "--config",
            schemaConfigPath,
            "--output",
            outputPath,
          ],
          { stdio: "pipe" }
        );

        const graph = fs.readJsonSync(outputPath)["@graph"];
        const subject = graph.find((entity) =>
          entity["@type"] === "rdf:Property" &&
          entity["prov:specializationOf"]?.["@id"] === `${namespace}subject`
        );
        const otherTerm = graph.find((entity) =>
          entity["@type"] === "rdf:Property" &&
          entity["prov:specializationOf"]?.["@id"] === `${namespace}otherTerm`
        );
        const configuredOnly = graph.find((entity) =>
          entity["@type"] === "rdf:Property" &&
          entity["prov:specializationOf"]?.["@id"] === `${namespace}configuredOnly`
        );
        const itemList = graph.find((entity) => entity["@id"] === "#subjectInstances");
        const descriptor = graph.find((entity) => entity["@id"] === "#hasSpecializedSchema");

        assert.deepEqual(subject.rangeIncludes, [{ "@id": "#subjectInstances" }]);
        assert.ok(configuredOnly);
        assert.ok(itemList);
        assert.equal(
          configuredOnly.rangeIncludes.some((range) => range["@id"] === itemList["@id"]),
          configured
        );
        assert.equal(itemList["@type"], "ItemList");
        assert.equal(itemList.name, "Subject");
        assert.equal(itemList.description, "Allowed subject values.");
        assert.deepEqual(itemList.itemListElement, [
          { "@id": `${namespace}Health` },
          { "@id": `${namespace}Education` },
          "Other subject",
        ]);
        assert.ok(descriptor.hasPart.some((part) => part["@id"] === itemList["@id"]));
        assert.ok(otherTerm.rangeIncludes.length > 0);
        assert.ok(otherTerm.rangeIncludes.every((range) => range["@id"] !== itemList["@id"]));
      }
    }
  });

  it("uses config inputCrates relative to the config when --input is omitted", function () {
    const configDir = path.join(tempDir, "input-config");
    const configPath = path.join(configDir, "infer-masp.json");
    fs.ensureDirSync(configDir);
    fs.writeJsonSync(configPath, {
      inputCrates: ["../crate", "../second-crate"],
    });

    for (const mode of ["--schema", "--profile"]) {
      const outputPath = path.join(tempDir, mode.slice(2), "ro-crate-metadata.json");
      execFileSync(
        process.execPath,
        [
          path.join(__dirname, "..", "scripts", "infer-masp.js"),
          mode,
          "--config",
          configPath,
          "--output",
          outputPath,
        ],
        { stdio: "pipe" }
      );

      const classes = fs.readJsonSync(outputPath)["@graph"].filter((entity) =>
        entity["@type"] === "rdfs:Class"
      );
      assert.ok(classes.some((entity) =>
        entity["prov:specializationOf"]?.some(
          (type) => type["@id"] === "http://schema.org/Person"
        )
      ));
      assert.ok(classes.some((entity) =>
        entity["prov:specializationOf"]?.some(
          (type) => type["@id"] === "http://schema.org/Organization"
        )
      ));
    }
  });

  it("uses explicit --input values instead of inputCrates when both are provided", function () {
    const configPath = path.join(tempDir, "input-override-config.json");
    const outputPath = path.join(tempDir, "input-override-output.json");
    fs.writeJsonSync(configPath, { inputCrates: ["missing-crate.json"] });

    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--input",
        secondMetadataPath,
        "--config",
        configPath,
        "--output",
        outputPath,
      ],
      { stdio: "pipe" }
    );

    const classes = fs.readJsonSync(outputPath)["@graph"].filter((entity) =>
      entity["@type"] === "rdfs:Class"
    );
    assert.ok(classes.some((entity) =>
      entity["prov:specializationOf"]?.some(
        (type) => type["@id"] === "http://schema.org/Organization"
      )
    ));
    assert.ok(!classes.some((entity) =>
      entity["prov:specializationOf"]?.some(
        (type) => type["@id"] === "http://schema.org/Person"
      )
    ));
  });

  it("requires input from --input or inputCrates in --config", function () {
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
      ],
      { encoding: "utf8" }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Provide at least one crate with --input or inputCrates in --config/);
  });

  it("validates inputCrates as an array of non-empty paths or URLs", function () {
    const configPath = path.join(tempDir, "invalid-input-config.json");
    fs.writeJsonSync(configPath, { inputCrates: ["", 123] });
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--config",
        configPath,
      ],
      { encoding: "utf8" }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /'inputCrates' must be an array of non-empty crate paths or URLs/);
  });

  it("validates itemLists entries and requires an observed property with an ItemList range", function () {
    const configPath = path.join(tempDir, "invalid-item-list-config.json");
    const script = path.join(__dirname, "..", "scripts", "infer-masp.js");
    fs.writeJsonSync(configPath, { itemLists: "name" });
    const invalidArray = spawnSync(
      process.execPath,
      [script, "--schema", "--input", metadataPath, "--config", configPath],
      { encoding: "utf8" }
    );

    assert.equal(invalidArray.status, 1);
    assert.match(invalidArray.stderr, /'itemLists' must be an array of non-empty property names or IRIs/);

    for (const [itemListProperty, expectedError] of [
      ["notObserved", /does not occur in the input crates/],
      ["name", /has no ItemList range in the supplied schemas/],
    ]) {
      fs.writeJsonSync(configPath, { itemLists: [itemListProperty] });
      const result = spawnSync(
        process.execPath,
        [
          script,
          "--schema",
          "--input",
          metadataPath,
          "--config",
          configPath,
        ],
        { encoding: "utf8" }
      );

      assert.equal(result.status, 1);
      assert.match(result.stderr, expectedError);
    }
  });

  it("writes a crate directory and runs documentation generation when requested", function () {
    const outputDir = path.join(tempDir, "generated-crate");
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--input",
        path.dirname(metadataPath),
        "--input",
        path.dirname(secondMetadataPath),
        "--schema-input",
        schemaPath,
        "--schema-input",
        secondSchemaPath,
        "--output",
        outputDir,
        "--generate-docs",
      ],
      { stdio: "pipe" }
    );

    assert.ok(fs.existsSync(path.join(outputDir, "ro-crate-metadata.json")));
    assert.equal(
      fs.readFileSync(path.join(outputDir, "schema-text.md"), "utf8"),
      "${rules.all}\n${rules.allItemLists}\n"
    );
    assert.ok(fs.existsSync(path.join(outputDir, "schema-documentation.md")));
    assert.ok(!fs.existsSync(path.join(outputDir, "profile-documentation.md")));
  });

  it("creates one profile subclass per unique property set without a review file", function () {
    const outputDir = path.join(tempDir, "generated-profile");
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--profile",
        "--input",
        path.dirname(metadataPath),
        "--input",
        path.dirname(secondMetadataPath),
        "--schema-input",
        schemaPath,
        "--output",
        outputDir,
        "--generate-docs",
      ],
      { stdio: "pipe" }
    );

    const crate = fs.readJsonSync(path.join(outputDir, "ro-crate-metadata.json"));
    const root = new ROCrate(crate, { link: true }).rootDataset;
    const graph = crate["@graph"];
    const classes = graph.filter((entity) => entity["@type"] === "rdfs:Class");
    const personBase = classes.find((entity) =>
      entity["prov:specializationOf"]?.length === 1 &&
      entity["prov:specializationOf"][0]["@id"] === "http://schema.org/Person"
    );
    assert.ok(personBase);
    assert.equal(personBase["@id"], "#class_Person");
    assert.ok(!fs.existsSync(path.join(outputDir, "profile-review.json")));
    const personVariants = classes.filter((entity) =>
      entity["rdfs:subClassOf"]?.some((parent) => parent["@id"] === personBase["@id"])
    );
    const properties = graph.filter((entity) => entity["@type"] === "rdf:Property");

    assert.ok(root["@type"].includes("http://www.w3.org/ns/dx/prof/Profile"));
    assert.equal(personVariants.length, 2);
    assert.ok(personVariants.every((variant) =>
      /^#profile_Person_(age_name|affiliation_name)$/.test(variant["@id"])
    ));
    assert.equal(
      fs.readFileSync(path.join(outputDir, "profile-text.md"), "utf8"),
      "${rules.all}\n${rules.allItemLists}\n"
    );
    const documentationPath = path.join(outputDir, "profile-documentation.md");
    const documentation = fs.readFileSync(documentationPath, "utf8");
    const htmlDocumentation = fs.readFileSync(path.join(outputDir, "index.html"), "utf8");
    assert.match(documentation, /\*\*Subclasses:\*\* <a href="#profile_Person_/);
    assert.match(documentation, /\*\*Subclass of:\*\* <a href="#class_Person"/);
    assert.match(htmlDocumentation, /<strong>Subclasses:<\/strong>/);
    assert.match(htmlDocumentation, /<strong>Subclass of:<\/strong>/);
    const personNameProperties = properties.filter((entity) =>
      entity["prov:specializationOf"]?.["@id"] === "http://schema.org/name" &&
      entity.domainIncludes?.some((domain) =>
        personVariants.some((variant) => variant["@id"] === domain["@id"])
      )
    );
    assert.equal(personNameProperties.length, 2);
    for (const property of personNameProperties) {
      const domainId = property.domainIncludes[0]["@id"];
      const ownerClass = personVariants.find((variant) => variant["@id"] === domainId);
      assert.match(property["@id"], /^#profile_property_name_profile_Person_/);
      assert.equal(property.name, `name (${ownerClass.name})`);
      assert.equal(property["rdfs:label"], `name (${ownerClass.name})`);
    }
    for (const variant of personVariants) {
      const variantProperties = properties.filter((property) =>
        property.domainIncludes?.some((domain) => domain["@id"] === variant["@id"])
      );
      assert.ok(variantProperties.length > 0);
      for (const property of variantProperties) {
        assert.equal(property?.["sh:minCount"], 1);
      }
    }
  });

  it("uses the base class directly when it has only one property set", function () {
    const outputDir = path.join(tempDir, "single-variant-profile");
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--profile",
        "--input",
        path.dirname(metadataPath),
        "--input",
        path.dirname(secondMetadataPath),
        "--output",
        outputDir,
      ],
      { stdio: "pipe" }
    );

    const graph = fs.readJsonSync(path.join(outputDir, "ro-crate-metadata.json"))["@graph"];
    const classes = graph.filter((entity) => entity["@type"] === "rdfs:Class");
    const studyBase = classes.find((entity) =>
      entity["prov:specializationOf"]?.length === 1 &&
      entity["prov:specializationOf"][0]["@id"] === "http://schema.org/Study"
    );
    const studySubclasses = classes.filter((entity) =>
      entity["rdfs:subClassOf"]?.some((parent) => parent["@id"] === studyBase["@id"])
    );
    const relatedTo = graph.find((entity) =>
      entity["@type"] === "rdf:Property" &&
      entity["prov:specializationOf"]?.["@id"] === "http://schema.org/relatedTo" &&
      entity.domainIncludes?.some((domain) => domain["@id"] === studyBase["@id"])
    );
    assert.ok(studyBase);
    assert.deepEqual(studySubclasses, []);
    assert.ok(relatedTo);
    assert.deepEqual(relatedTo.domainIncludes, [{ "@id": studyBase["@id"] }]);
    assert.equal(relatedTo["sh:minCount"], 1);
    assert.match(relatedTo.name, /\(Study\)$/);
    assert.ok(!fs.existsSync(path.join(outputDir, "profile-review.json")));
  });

  it("merges configured subclasses into one optional-property class on rerun", function () {
    const outputDir = path.join(tempDir, "collapsed-profile");
    const script = path.join(__dirname, "..", "scripts", "infer-masp.js");
    const inputs = [
      "--profile",
      "--input",
      path.dirname(metadataPath),
      "--input",
      path.dirname(secondMetadataPath),
      "--output",
      outputDir,
    ];
    execFileSync(process.execPath, [script, ...inputs], { stdio: "pipe" });

    const initialGraph = fs.readJsonSync(
      path.join(outputDir, "ro-crate-metadata.json")
    )["@graph"];
    const initialClasses = initialGraph.filter((entity) => entity["@type"] === "rdfs:Class");
    const initialPersonBase = initialClasses.find((entity) =>
      entity["prov:specializationOf"]?.length === 1 &&
      entity["prov:specializationOf"][0]["@id"] === "http://schema.org/Person"
    );
    assert.ok(initialPersonBase);
    const personVariantIds = initialClasses
      .filter((entity) =>
        entity["rdfs:subClassOf"]?.some(
          (parent) => parent["@id"] === initialPersonBase["@id"]
        )
      )
      .map((entity) => entity["@id"]);
    assert.equal(personVariantIds.length, 2);
    const configPath = path.join(tempDir, "collapse-config.json");
    fs.writeJsonSync(configPath, { collapse: [personVariantIds] });
    execFileSync(
      process.execPath,
      [script, ...inputs, "--config", configPath],
      { stdio: "pipe" }
    );

    const crate = fs.readJsonSync(path.join(outputDir, "ro-crate-metadata.json"));
    const classes = crate["@graph"].filter((entity) => entity["@type"] === "rdfs:Class");
    const personBase = classes.find((entity) =>
      entity["prov:specializationOf"]?.length === 1 &&
      entity["prov:specializationOf"][0]["@id"] === "http://schema.org/Person"
    );
    assert.ok(personBase);
    const personVariants = classes.filter((entity) =>
      entity["rdfs:subClassOf"]?.some((parent) => parent["@id"] === personBase["@id"])
    );
    const propertyEntities = crate["@graph"].filter((entity) => entity["@type"] === "rdf:Property");
    const personProperties = ["age", "affiliation", "name"].map((name) =>
      propertyEntities.find((entity) =>
        entity["prov:specializationOf"]?.["@id"] === `http://schema.org/${name}` &&
        entity.domainIncludes?.some((domain) => domain["@id"] === personBase["@id"])
      )
    );

    assert.equal(personVariants.length, 0);
    assert.ok(personProperties.every(Boolean));
    assert.ok(personProperties
      .filter((property) => property["prov:specializationOf"]["@id"] !== "http://schema.org/name")
      .every((property) => property["sh:minCount"] === undefined));
    assert.equal(
      personProperties.find((property) =>
        property["prov:specializationOf"]["@id"] === "http://schema.org/name"
      )["sh:minCount"],
      1
    );
    assert.ok(personProperties.every((property) =>
      property.name.endsWith("(Person)")
    ));
  });

  it("keeps configured profile types under the base class", function () {
    const cratePath = path.join(tempDir, "media-crate.json");
    const configPath = path.join(tempDir, "infer-masp.json");
    const outputDir = path.join(tempDir, "media-profile");
    writeCrateFixture(cratePath, {
      "@context": [
        "https://w3id.org/ro/crate/1.2/context",
        { "@vocab": "http://schema.org/", schema: "http://schema.org/" },
      ],
      "@graph": [
        { "@id": "./", "@type": "Dataset" },
        {
          "@id": "#image",
          "@type": "schema:MediaObject",
          name: "Image",
          caption: "Image caption",
        },
        {
          "@id": "#video",
          "@type": "schema:MediaObject",
          name: "Video",
          duration: 30,
        },
      ],
    });
    fs.writeJsonSync(configPath, { noSubclassesFor: ["MediaObject"] });

    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--profile",
        "--input",
        cratePath,
        "--config",
        configPath,
        "--output",
        outputDir,
      ],
      { stdio: "pipe" }
    );

    const graph = fs.readJsonSync(path.join(outputDir, "ro-crate-metadata.json"))["@graph"];
    const classes = graph.filter((entity) => entity["@type"] === "rdfs:Class");
    const mediaObject = classes.find((entity) =>
      entity["prov:specializationOf"]?.some(
        (type) => type["@id"] === "http://schema.org/MediaObject"
      )
    );
    assert.ok(mediaObject);
    assert.equal(
      classes.filter((entity) =>
        entity["rdfs:subClassOf"]?.some((parent) => parent["@id"] === mediaObject["@id"])
      ).length,
      0
    );

    const mediaProperties = graph.filter((entity) =>
      entity["@type"] === "rdf:Property" &&
      entity.domainIncludes?.some((domain) => domain["@id"] === mediaObject["@id"])
    );
    assert.equal(mediaProperties.length, 3);
    for (const property of mediaProperties) {
      assert.match(property.name, /\(MediaObject\)$/);
      assert.match(property["rdfs:label"], /\(MediaObject\)$/);
    }
    assert.equal(
      mediaProperties.find((property) =>
        property["prov:specializationOf"]["@id"] === "http://schema.org/name"
      )["sh:minCount"],
      1
    );
    assert.ok(mediaProperties
      .filter((property) => property["prov:specializationOf"]["@id"] !== "http://schema.org/name")
      .every((property) => property["sh:minCount"] === undefined));

    assert.ok(!fs.existsSync(path.join(outputDir, "profile-review.json")));
  });

  it("rejects configured types that do not occur in the input crates", function () {
    const configPath = path.join(tempDir, "invalid-infer-masp.json");
    fs.writeJsonSync(configPath, { noSubclassesFor: ["NotObserved"] });
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--profile",
        "--input",
        path.dirname(metadataPath),
        "--config",
        configPath,
        "--output",
        path.join(tempDir, "invalid-profile"),
      ],
      { encoding: "utf8" }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /does not occur in the input crates/);
  });

  it("rejects profile-only config settings in schema mode", function () {
    const configPath = path.join(tempDir, "schema-mode-config.json");
    fs.writeJsonSync(configPath, { noSubclassesFor: ["MediaObject"] });
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--input",
        path.dirname(metadataPath),
        "--config",
        configPath,
      ],
      { encoding: "utf8" }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /'noSubclassesFor' can only be used with profile inference/);

    fs.writeJsonSync(configPath, { collapse: [["#profile_A", "#profile_B"]] });
    const collapseResult = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--input",
        path.dirname(metadataPath),
        "--config",
        configPath,
      ],
      { encoding: "utf8" }
    );
    assert.equal(collapseResult.status, 1);
    assert.match(collapseResult.stderr, /'collapse' can only be used with profile inference/);
  });

  it("infers profile subclasses from the UDHR subcollections example", function () {
    const fixture = path.join(__dirname, "..", "test_data", "infer-masp", "udhr-subset.json");
    const outputPath = path.join(tempDir, "udhr-profile", "ro-crate-metadata.json");
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--profile",
        "--input",
        fixture,
        "--output",
        outputPath,
      ],
      { stdio: "pipe" }
    );

    const graph = fs.readJsonSync(outputPath)["@graph"];
    const classes = graph.filter((entity) => entity["@type"] === "rdfs:Class");
    const repositoryObject = classes.find((entity) =>
      entity["prov:specializationOf"]?.length === 1 &&
      entity["prov:specializationOf"][0]["@id"] === "http://schema.org/RepositoryObject"
    );
    assert.ok(repositoryObject);
    const variants = classes.filter((entity) =>
      entity["rdfs:subClassOf"]?.some((parent) => parent["@id"] === repositoryObject["@id"])
    );
    assert.equal(variants.length, 2);
    assert.ok(graph.some((property) =>
      property["@type"] === "rdf:Property" &&
      property["prov:specializationOf"]?.["@id"] === "https://w3id.org/ldac/terms#mainText" &&
      property.domainIncludes?.some((domain) =>
        variants.some((variant) => variant["@id"] === domain["@id"])
      )
    ));
  });

  it("rejects collapse config that refers to an unknown profile subclass", function () {
    const configPath = path.join(tempDir, "unknown-collapse-config.json");
    fs.writeJsonSync(configPath, { collapse: [["#unknown-a", "#unknown-b"]] });
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--profile",
        "--input",
        path.dirname(metadataPath),
        "--config",
        configPath,
      ],
      { encoding: "utf8" }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /refers to unknown profile subclass/);
  });

  it("requires each collapse group to contain at least two subclass IDs", function () {
    const configPath = path.join(tempDir, "invalid-collapse-config.json");
    fs.writeJsonSync(configPath, { collapse: [["#profile_Person_name"]] });
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--profile",
        "--input",
        path.dirname(metadataPath),
        "--config",
        configPath,
      ],
      { encoding: "utf8" }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /'collapse' must be an array of groups/);
  });

  it("requires exactly one inference mode", function () {
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "..", "scripts", "infer-masp.js"),
        "--schema",
        "--profile",
      ],
      { encoding: "utf8" }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Choose either --schema or --profile/);
  });
});
