"use strict";

const { markdownStructure, sectionNodes } = require("./markdown");

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isAbsent(value) {
  return value === undefined
    || value === null
    || value === ""
    || (Array.isArray(value) && value.length === 0);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function validActor(value) {
  if (!nonEmptyString(value) || /\s/.test(value)) {
    return false;
  }
  const scheme = value.match(/^([A-Za-z][A-Za-z0-9+.-]*):([^:]+)$/);
  if (scheme && scheme[2].trim() === scheme[2]) {
    return true;
  }
  const producer = value.match(/^([^/:]+)\/([^/:]+)$/);
  return Boolean(producer && producer[1].trim() && producer[2].trim());
}

function diagnostic(code, field, message) {
  return {
    code,
    field,
    severity: "warning",
    layer: "v0.3",
    message,
  };
}

function validIsoDate(value) {
  if (typeof value !== "string") {
    return false;
  }
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= monthDays[month - 1];
}

function validIsoDateTime(value) {
  if (typeof value !== "string") {
    return false;
  }
  const match = value.match(
    /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?([Zz]|[+-](\d{2}):(\d{2}))$/,
  );
  if (!match || !validIsoDate(match[1])) {
    return false;
  }
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = match[4] === undefined ? 0 : Number(match[4]);
  const offsetHour = match[6] === undefined ? 0 : Number(match[6]);
  const offsetMinute = match[7] === undefined ? 0 : Number(match[7]);
  return hour <= 23
    && minute <= 59
    && second <= 59
    && offsetHour <= 23
    && offsetMinute <= 59
    && Number.isFinite(Date.parse(value));
}

function parseTimestamp(value) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value !== "string" || value.trim() !== value || value === "") {
    return null;
  }
  if (validIsoDate(value)) {
    return `${value}T00:00:00.000Z`;
  }
  if (validIsoDateTime(value)) {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
  }
  return null;
}

function validTimestamp(value) {
  return parseTimestamp(value) !== null;
}

function timestampValue(value) {
  return value instanceof Date ? parseTimestamp(value) : value;
}

function normalizeAsOf(value) {
  if (value === undefined || value === null || value === "") {
    return new Date().toISOString();
  }
  const parsed = parseTimestamp(value);
  if (parsed === null) {
    throw new TypeError("asOf must be a valid Date, ISO date, or RFC 3339 date-time with offset.");
  }
  return parsed;
}

function normalizeUsageWindow(value, field, diagnostics) {
  if (isAbsent(value)) {
    return null;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(diagnostic(
      "invalid_usage_window",
      field,
      "usage_window must be a mapping with from and to timestamps.",
    ));
    return null;
  }
  const from = parseTimestamp(value.from);
  const to = parseTimestamp(value.to);
  if (!from || !to || Date.parse(from) > Date.parse(to)) {
    diagnostics.push(diagnostic(
      "invalid_usage_window",
      field,
      "usage_window must contain valid from and to timestamps with from not later than to.",
    ));
    return null;
  }
  return Object.assign({}, value, {
    from: timestampValue(value.from),
    to: timestampValue(value.to),
  });
}

function normalizeSources(frontmatter, diagnostics) {
  const usageWindow = normalizeUsageWindow(frontmatter.usage_window, "usage_window", diagnostics);
  if (isAbsent(frontmatter.sources)) {
    return { sources: [], origin: "none", usageWindow };
  }
  const candidates = isPlainObject(frontmatter.sources)
    ? [frontmatter.sources]
    : frontmatter.sources;
  if (!Array.isArray(candidates)) {
    diagnostics.push(diagnostic("invalid_sources", "sources", "sources must be a mapping or a list of mappings when present."));
    return { sources: [], origin: "native", usageWindow };
  }

  const sources = [];
  candidates.forEach((entry, index) => {
    const field = `sources[${index}]`;
    if (!isPlainObject(entry)) {
      diagnostics.push(diagnostic("invalid_source_entry", field, "Each sources entry must be a mapping; the invalid entry was ignored."));
      return;
    }
    if (!nonEmptyString(entry.resource)) {
      diagnostics.push(diagnostic("missing_source_resource", `${field}.resource`, "A source entry requires a non-empty resource; the invalid entry was ignored."));
      return;
    }
    if (hasOwn(entry, "id") && !isAbsent(entry.id) && typeof entry.id !== "string") {
      diagnostics.push(diagnostic("invalid_source_id", `${field}.id`, "A source id should be a non-empty scalar."));
    }
    if (hasOwn(entry, "author") && !isAbsent(entry.author) && !validActor(entry.author)) {
      diagnostics.push(diagnostic("invalid_source_author", `${field}.author`, "A source author should use the OKF actor convention."));
    }
    if (hasOwn(entry, "usage_count") && !isAbsent(entry.usage_count) && (
      typeof entry.usage_count !== "number"
      || !Number.isFinite(entry.usage_count)
      || entry.usage_count < 0
    )) {
      diagnostics.push(diagnostic("invalid_source_usage_count", `${field}.usage_count`, "A source usage_count must be a non-negative finite number."));
    }
    if (hasOwn(entry, "last_modified") && !isAbsent(entry.last_modified) && !validTimestamp(entry.last_modified)) {
      diagnostics.push(diagnostic("invalid_source_last_modified", `${field}.last_modified`, "A source last_modified value must be an ISO date or RFC 3339 date-time with offset."));
    }
    const entryUsageWindow = normalizeUsageWindow(entry.usage_window, `${field}.usage_window`, diagnostics);
    sources.push(Object.assign({}, entry, {
      usageWindow: entryUsageWindow || usageWindow,
      valid: true,
    }));
  });
  return { sources, origin: "native", usageWindow };
}

function normalizeGenerated(frontmatter, diagnostics) {
  if (isAbsent(frontmatter.generated)) {
    return { generated: null, origin: "none" };
  }
  const value = frontmatter.generated;
  if (!isPlainObject(value)) {
    diagnostics.push(diagnostic("invalid_generated", "generated", "generated must be a mapping when present."));
    return { generated: null, origin: "native" };
  }
  if (!validActor(value.by)) {
    diagnostics.push(diagnostic("missing_generated_by", "generated.by", "generated.by requires a valid OKF actor; generated was ignored."));
    return { generated: null, origin: "native" };
  }
  let valid = true;
  let at = null;
  if (!isAbsent(value.at)) {
    const parsedAt = parseTimestamp(value.at);
    if (!parsedAt) {
      diagnostics.push(diagnostic("invalid_generated_at", "generated.at", "generated.at must be an ISO date or RFC 3339 date-time with offset."));
      valid = false;
    } else {
      at = timestampValue(value.at);
    }
  }
  return {
    generated: Object.assign({}, value, {
      by: value.by,
      at,
      atInvalid: hasOwn(value, "at") && !isAbsent(value.at) && !valid,
      valid,
    }),
    origin: "native",
  };
}

function normalizeVerified(value, present, diagnostics) {
  if (!present || isAbsent(value)) {
    return { events: [], valid: true };
  }
  const candidates = isPlainObject(value) ? [value] : value;
  if (!Array.isArray(candidates)) {
    diagnostics.push(diagnostic("invalid_verified", "verified", "verified must be a mapping or a list of mappings."));
    return { events: [], valid: false };
  }

  const events = [];
  let invalidEvents = 0;
  candidates.forEach((entry, index) => {
    const field = `verified[${index}]`;
    if (!isPlainObject(entry)) {
      diagnostics.push(diagnostic("invalid_verified_event", field, "Each verification event must be a mapping; the invalid event was ignored."));
      invalidEvents += 1;
      return;
    }
    if (!validActor(entry.by)) {
      diagnostics.push(diagnostic("invalid_verified_actor", `${field}.by`, "A verification event requires a valid actor; the invalid event was ignored."));
      invalidEvents += 1;
      return;
    }
    const parsedAt = parseTimestamp(entry.at);
    if (!parsedAt) {
      diagnostics.push(diagnostic("invalid_verified_at", `${field}.at`, "A verification event requires an ISO date or RFC 3339 date-time with offset; the invalid event was ignored."));
      invalidEvents += 1;
      return;
    }
    events.push(Object.assign({}, entry, {
      by: entry.by,
      at: timestampValue(entry.at),
    }));
  });
  return { events, valid: invalidEvents === 0 };
}

function currentVerificationEvents(events, generated) {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }
  if (!generated) {
    return events.slice();
  }
  if (generated.atInvalid) {
    return [];
  }
  const generatedAt = parseTimestamp(generated.at);
  if (!generatedAt) {
    return events.slice();
  }
  return events.filter((entry) => {
    const verifiedAt = parseTimestamp(entry.at);
    return verifiedAt !== null && Date.parse(verifiedAt) >= Date.parse(generatedAt);
  });
}

function deriveTrustTier(events, generated) {
  const current = currentVerificationEvents(events, generated);
  if (current.length === 0) {
    return "unverified";
  }
  return current.some((entry) => /^human:.+/.test(String(entry.by || "")))
    ? "human-reviewed"
    : "machine-confirmed";
}

function normalizeLifecycle(frontmatter, asOf, diagnostics) {
  const lifecycle = {
    status: "stable",
    statusKnown: true,
    statusProvided: false,
    staleAfter: null,
    freshness: "unspecified",
    asOf,
  };
  if (!isAbsent(frontmatter.status)) {
    lifecycle.statusProvided = true;
    if (typeof frontmatter.status === "string" && frontmatter.status.trim() !== "") {
      lifecycle.status = frontmatter.status;
      lifecycle.statusKnown = ["draft", "stable", "deprecated"].includes(frontmatter.status);
    } else {
      lifecycle.status = frontmatter.status;
      lifecycle.statusKnown = false;
    }
    if (!lifecycle.statusKnown) {
      diagnostics.push(diagnostic("invalid_status", "status", "status is outside the draft|stable|deprecated vocabulary; the raw value was preserved and is excluded from current knowledge."));
    }
  }

  if (!isAbsent(frontmatter.stale_after)) {
    const staleAfter = parseTimestamp(frontmatter.stale_after);
    if (!staleAfter) {
      lifecycle.staleAfter = timestampValue(frontmatter.stale_after);
      lifecycle.freshness = "invalid";
      diagnostics.push(diagnostic("invalid_stale_after", "stale_after", "stale_after must be an ISO date or RFC 3339 date-time with offset; it is never treated as fresh."));
    } else {
      lifecycle.staleAfter = timestampValue(frontmatter.stale_after);
      lifecycle.freshness = Date.parse(asOf) >= Date.parse(staleAfter) ? "stale" : "fresh";
    }
  }
  return lifecycle;
}

function extractInlineComputation(body) {
  const structure = markdownStructure(body);
  const blocks = [];
  const sections = structure.headings.filter((heading) => (
    heading.text.toLowerCase() === "computation"
  ));
  sections.forEach((heading) => {
    const nodes = new Set(sectionNodes(heading));
    structure.codeBlocks
      .filter((block) => block.fenced && nodes.has(block.node))
      .forEach((block) => {
        blocks.push({
          language: block.language,
          content: block.content,
          closed: Boolean(block.fenced && block.closed),
          sectionLine: heading.startLine,
          startLine: block.startLine,
          endLine: block.endLine,
        });
      });
  });
  return {
    sectionCount: sections.length,
    blocks,
  };
}

function normalizeParameters(value, diagnostics) {
  if (isAbsent(value)) {
    return [];
  }
  const candidates = isPlainObject(value) ? [value] : value;
  if (!Array.isArray(candidates)) {
    diagnostics.push(diagnostic("invalid_computation_parameters", "parameters", "parameters must be a mapping or a list of mappings when present."));
    return [];
  }
  const seen = new Set();
  const parameters = [];
  candidates.forEach((entry, index) => {
    const field = `parameters[${index}]`;
    if (!isPlainObject(entry)) {
      diagnostics.push(diagnostic("invalid_computation_parameter", field, "Each parameter must be a mapping; the invalid entry was ignored."));
      return;
    }
    if (!nonEmptyString(entry.name) || !nonEmptyString(entry.type)) {
      diagnostics.push(diagnostic("invalid_computation_parameter", field, "Each parameter requires non-empty name and type; the invalid entry was ignored."));
      return;
    }
    const name = String(entry.name);
    if (seen.has(name)) {
      diagnostics.push(diagnostic("duplicate_computation_parameter", `${field}.name`, `Duplicate computation parameter was ignored: ${name}`));
      return;
    }
    seen.add(name);
    if (hasOwn(entry, "required") && !isAbsent(entry.required) && typeof entry.required !== "boolean") {
      diagnostics.push(diagnostic("invalid_computation_parameter_required", `${field}.required`, "parameter.required must be boolean when present; false was used."));
    }
    parameters.push(Object.assign({}, entry, {
      name,
      type: String(entry.type),
      required: typeof entry.required === "boolean" ? entry.required : false,
    }));
  });
  return parameters;
}

function normalizeExecutor(value, diagnostics) {
  if (isAbsent(value)) {
    return null;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(diagnostic("invalid_computation_executor", "executor", "executor must be a mapping."));
    return null;
  }
  let valid = true;
  if (!nonEmptyString(value.resource)) {
    diagnostics.push(diagnostic("missing_executor_resource", "executor.resource", "executor.resource must be a non-empty path or URI."));
    valid = false;
  }
  if (!Array.isArray(value.receipt)
    || value.receipt.length === 0
    || value.receipt.some((entry) => !nonEmptyString(entry))) {
    diagnostics.push(diagnostic("invalid_executor_receipt", "executor.receipt", "executor.receipt must be a non-empty list of field names."));
    valid = false;
  }
  const receipt = Array.isArray(value.receipt) ? value.receipt.map(String) : [];
  if (new Set(receipt).size !== receipt.length) {
    diagnostics.push(diagnostic("duplicate_executor_receipt_field", "executor.receipt", "executor.receipt field names must be unique."));
    valid = false;
  }
  return Object.assign({}, value, {
    resource: nonEmptyString(value.resource) ? value.resource : null,
    receipt,
    valid,
  });
}

function normalizeAttester(value, diagnostics) {
  if (isAbsent(value)) {
    diagnostics.push(diagnostic("missing_computation_attester", "attester", "An attestable computation requires an attester contract."));
    return null;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(diagnostic("invalid_computation_attester", "attester", "attester must be a mapping."));
    return null;
  }
  const valid = nonEmptyString(value.resource);
  if (!valid) {
    diagnostics.push(diagnostic("missing_attester_resource", "attester.resource", "attester.resource must be a non-empty path or URI."));
  }
  return Object.assign({}, value, {
    resource: valid ? value.resource : null,
    valid,
  });
}

function normalizeAttestedComputation(frontmatter, body, diagnostics) {
  if (frontmatter.type !== "Attested Computation") {
    return null;
  }
  const start = diagnostics.length;
  let runtime = null;
  if (isAbsent(frontmatter.runtime)) {
    diagnostics.push(diagnostic("missing_computation_runtime", "runtime", "An Attested Computation requires runtime."));
  } else if (!nonEmptyString(frontmatter.runtime)) {
    diagnostics.push(diagnostic("invalid_computation_runtime", "runtime", "runtime must be a non-empty scalar."));
  } else {
    runtime = String(frontmatter.runtime);
  }

  const parameters = normalizeParameters(frontmatter.parameters, diagnostics);
  const inline = extractInlineComputation(body);
  const hasFileField = hasOwn(frontmatter, "computation") && !isAbsent(frontmatter.computation);
  const filePath = hasFileField && nonEmptyString(frontmatter.computation)
    ? frontmatter.computation
    : null;
  if (hasFileField && !filePath) {
    diagnostics.push(diagnostic("invalid_computation_path", "computation", "computation must be a non-empty path when present."));
  }
  if (inline.sectionCount > 1) {
    diagnostics.push(diagnostic("multiple_inline_computation_sections", "body.Computation", "Multiple Computation sections were found; the first section was used."));
  }
  if (inline.blocks.length > 1) {
    diagnostics.push(diagnostic("multiple_inline_computation_blocks", "body.Computation", "More than one fenced code block was found; the first block was used."));
  }
  if (inline.blocks.some((block) => !block.closed)) {
    diagnostics.push(diagnostic("unclosed_inline_computation", "body.Computation", "The inline computation fence is not closed."));
  }
  if (filePath && inline.blocks.length > 0) {
    diagnostics.push(diagnostic(
      "conflicting_computation_sources",
      "computation",
      "Use either computation file path or an inline fenced computation, not both; the file path wins.",
    ));
  }

  const firstInline = inline.blocks[0] || null;
  let computation = null;
  if (filePath) {
    computation = { mode: "file", path: filePath };
  } else if (!hasFileField && firstInline && firstInline.closed) {
    computation = Object.assign({ mode: "inline" }, firstInline);
  } else if (!hasFileField && !firstInline) {
    diagnostics.push(diagnostic(
      "missing_computation",
      "body.Computation",
      "Provide computation as a file path or one fenced block under a Computation heading.",
    ));
  }

  const executor = normalizeExecutor(frontmatter.executor, diagnostics);
  const attester = normalizeAttester(frontmatter.attester, diagnostics);
  const hasRuntime = Boolean(runtime);
  const hasAttester = Boolean(attester && attester.valid);
  return {
    runtime,
    parameters,
    computation,
    executor,
    attester,
    inline,
    hasRuntime,
    hasAttester,
    structurallyAttestable: diagnostics.length === start,
    ready: Boolean(hasRuntime && hasAttester && computation && executor && executor.valid && diagnostics.length === start),
  };
}

function normalizeV03Signals(documentOrFrontmatter, options) {
  const input = documentOrFrontmatter || {};
  const document = isPlainObject(input) && isPlainObject(input.frontmatter) ? input : null;
  const frontmatter = document ? input.frontmatter : (isPlainObject(input) ? input : {});
  const config = options || {};
  const body = hasOwn(config, "body") ? config.body : document && hasOwn(document, "body") ? document.body : "";
  const asOf = normalizeAsOf(config.asOf);
  const diagnostics = [];

  let resource = null;
  if (!isAbsent(frontmatter.resource)) {
    if (nonEmptyString(frontmatter.resource)) {
      resource = frontmatter.resource;
    } else {
      diagnostics.push(diagnostic("invalid_resource", "resource", "resource must be a non-empty path or URI when present."));
    }
  }
  const provenance = normalizeSources(frontmatter, diagnostics);
  const generation = normalizeGenerated(frontmatter, diagnostics);
  const verification = normalizeVerified(frontmatter.verified, hasOwn(frontmatter, "verified"), diagnostics);
  const lifecycle = normalizeLifecycle(frontmatter, asOf, diagnostics);
  const computation = normalizeAttestedComputation(frontmatter, body, diagnostics);
  const currentVerifiedEvents = verification.valid
    ? currentVerificationEvents(verification.events, generation.generated)
    : [];

  return {
    raw: frontmatter,
    resource,
    sources: provenance.sources,
    sourcesOrigin: provenance.origin,
    usageWindow: provenance.usageWindow,
    generated: generation.generated,
    generatedOrigin: generation.origin,
    verifiedEvents: verification.events,
    currentVerifiedEvents,
    verificationValid: verification.valid,
    trustTier: verification.valid
      ? deriveTrustTier(verification.events, generation.generated)
      : "unverified",
    status: lifecycle.status,
    statusKnown: lifecycle.statusKnown,
    statusProvided: lifecycle.statusProvided,
    currentKnowledge: lifecycle.statusKnown && ["draft", "stable"].includes(lifecycle.status),
    staleAfter: lifecycle.staleAfter,
    freshness: lifecycle.freshness,
    asOf: lifecycle.asOf,
    computation,
    diagnostics,
  };
}

module.exports = {
  currentVerificationEvents,
  normalizeAsOf,
  normalizeV03Signals,
  parseTimestamp,
  validActor,
};
