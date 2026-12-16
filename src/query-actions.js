"use strict";

const crypto = require("node:crypto");
const { getProvenance: getSourceProvenance } = require("./computation");

const DEFAULT_QUERY_LIMIT = 50;
const MAX_QUERY_LIMIT = 200;
const MAX_FILTERS = 20;
const SUPPORTED_FILTER_OPERATORS = new Set([
  "eq",
  "ne",
  "contains",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
  "isNull",
  "isNotNull",
]);
const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ACTION_STATUSES = ["accepted", "running", "succeeded", "failed"];
const TERMINAL_ACTION_STATUSES = new Set(["succeeded", "failed"]);

class QueryActionError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "QueryActionError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertAllowedInputKeys(input, allowedKeys, label) {
  if (!isPlainObject(input)) {
    throw new QueryActionError("invalid_request", `${label} input must be a JSON object.`);
  }
  const allowed = new Set(allowedKeys);
  const unexpected = Object.keys(input).filter((key) => !allowed.has(key));
  if (unexpected.length) {
    throw new QueryActionError(
      "unexpected_input",
      `${label} does not accept: ${unexpected.join(", ")}.`,
      { fields: unexpected },
    );
  }
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const parts = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function safeIdentifier(value, field) {
  if (typeof value !== "string" || !SQL_IDENTIFIER.test(value)) {
    throw new QueryActionError(
      "invalid_bundle_mapping",
      `Trusted bundle mapping field ${field} must be a simple SQL identifier.`,
      { field },
    );
  }
  return value;
}

function normalizeToken(value) {
  return typeof value === "string" ? value.trim() : "";
}

function buildCursorCodec(secret) {
  const key = secret
    ? Buffer.from(String(secret), "utf8")
    : crypto.randomBytes(32);

  function sign(body) {
    return crypto.createHmac("sha256", key).update(body).digest("base64url");
  }

  return {
    encode(payload) {
      const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
      return `${body}.${sign(body)}`;
    },
    decode(token) {
      if (typeof token !== "string" || !token.includes(".")) {
        throw new QueryActionError("invalid_cursor", "Pagination cursor is invalid.");
      }
      const separator = token.lastIndexOf(".");
      const body = token.slice(0, separator);
      const signature = token.slice(separator + 1);
      const expected = sign(body);
      const actualBuffer = Buffer.from(signature, "utf8");
      const expectedBuffer = Buffer.from(expected, "utf8");
      if (actualBuffer.length !== expectedBuffer.length
        || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) {
        throw new QueryActionError("invalid_cursor", "Pagination cursor signature is invalid.");
      }
      try {
        const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
        if (!isPlainObject(payload)
          || payload.v !== 1
          || !Number.isSafeInteger(payload.offset)
          || payload.offset < 0
          || typeof payload.scope !== "string"
          || !payload.scope) {
          throw new Error("bad cursor payload");
        }
        return payload;
      } catch (_error) {
        throw new QueryActionError("invalid_cursor", "Pagination cursor payload is invalid.");
      }
    },
  };
}

function requireMethod(dependency, method, code, label) {
  if (!dependency || typeof dependency[method] !== "function") {
    throw new QueryActionError(code, `${label} is not configured or does not implement ${method}().`);
  }
}

function normalizeObjectDefinition(index, typeId) {
  const matches = [];
  const conceptList = Array.isArray(index && index.concepts) ? index.concepts : [];
  conceptList.forEach((doc) => {
    if (!doc || !doc.valid || doc.reserved) {
      return;
    }
    const ontology = doc.frontmatter && doc.frontmatter["x-cto-ontology"];
    const binding = doc.frontmatter && doc.frontmatter["x-cto-binding"];
    if (!isPlainObject(ontology) || !isPlainObject(binding)) {
      return;
    }
    if (String(ontology.id || "") !== typeId) {
      return;
    }
    matches.push({ doc, ontology, binding });
  });
  if (matches.length === 0) {
    throw new QueryActionError("unknown_object_type", `Unknown OKF object type: ${typeId}`);
  }
  if (matches.length > 1) {
    throw new QueryActionError(
      "ambiguous_object_type",
      `Multiple OKF concepts declare object type ${typeId}.`,
      { uris: matches.map((entry) => entry.doc.uri) },
    );
  }
  const match = matches[0];
  const bundleDefinition = (index.bundles || []).find((entry) => entry.id === match.doc.bundle);
  if (!bundleDefinition || bundleDefinition.okfVersion !== "0.3" || bundleDefinition.versionStatus !== "understood") {
    throw new QueryActionError(
      "unsupported_bundle_version",
      "Object queries require a Bundle explicitly declared as OKF v0.3.",
      { bundle: match.doc.bundle, version: bundleDefinition && bundleDefinition.okfVersion },
    );
  }
  const properties = isPlainObject(match.ontology.properties) ? match.ontology.properties : {};
  const fields = isPlainObject(match.binding.fields) ? match.binding.fields : {};
  const mapping = {
    typeId,
    title: match.doc.title,
    uri: match.doc.uri,
    bundle: match.doc.bundle,
    source: typeof match.binding.source === "string" ? match.binding.source : null,
    dataset: safeIdentifier(match.binding.dataset, "x-cto-binding.dataset"),
    key: typeof match.ontology.key === "string" ? match.ontology.key : null,
    properties: Object.create(null),
    columns: Object.create(null),
  };
  Object.keys(fields).forEach((property) => {
    if (!Object.prototype.hasOwnProperty.call(properties, property)) {
      throw new QueryActionError(
        "invalid_bundle_mapping",
        `Binding references property ${property} that is not declared by object type ${typeId}.`,
        { typeId, property },
      );
    }
    const propertyDefinition = isPlainObject(properties[property]) ? properties[property] : {};
    const column = safeIdentifier(fields[property], `x-cto-binding.fields.${property}`);
    mapping.properties[property] = {
      name: property,
      column,
      type: typeof propertyDefinition.type === "string" ? propertyDefinition.type : "string",
      required: propertyDefinition.required === true,
      enum: Array.isArray(propertyDefinition.enum) ? propertyDefinition.enum.slice() : undefined,
    };
    mapping.columns[column] = property;
  });
  if (mapping.key && !mapping.properties[mapping.key]) {
    throw new QueryActionError(
      "invalid_bundle_mapping",
      `Object key ${mapping.key} is not mapped to a physical field for ${typeId}.`,
      { typeId, key: mapping.key },
    );
  }
  if (!mapping.key) {
    throw new QueryActionError(
      "invalid_bundle_mapping",
      "Object type " + typeId + " must declare a stable key for deterministic pagination.",
      { typeId },
    );
  }
  if (Object.keys(mapping.properties).length === 0) {
    throw new QueryActionError(
      "invalid_bundle_mapping",
      `Object type ${typeId} does not declare any bound fields.`,
      { typeId },
    );
  }
  return mapping;
}

function normalizeFilter(entry, mapping, allowedFilterFields, label) {
  if (!isPlainObject(entry)) {
    throw new QueryActionError("invalid_filter", `${label} must be an object with field, operator, and value.`);
  }
  const unexpected = Object.keys(entry).filter((key) => !["field", "operator", "value"].includes(key));
  if (unexpected.length) {
    throw new QueryActionError(
      "invalid_filter",
      `${label} contains unexpected keys: ${unexpected.join(", ")}.`,
      { fields: unexpected },
    );
  }
  const field = normalizeToken(entry.field);
  const operator = normalizeToken(entry.operator);
  if (!field || !mapping.properties[field]) {
    throw new QueryActionError("unknown_filter_field", `${label} references an unknown or unbound field: ${field || "<missing>"}`);
  }
  if (!allowedFilterFields.has(field)) {
    throw new QueryActionError(
      "field_not_authorized",
      `Field ${field} is not authorized for filtering on ${mapping.typeId}.`,
      { field },
    );
  }
  if (!SUPPORTED_FILTER_OPERATORS.has(operator)) {
    throw new QueryActionError("unsupported_filter_operator", `Unsupported filter operator: ${operator || "<missing>"}`);
  }
  const hasValue = Object.prototype.hasOwnProperty.call(entry, "value");
  if (operator === "in") {
    if (!Array.isArray(entry.value) || entry.value.length === 0 || entry.value.length > 100) {
      throw new QueryActionError("invalid_filter", "The in operator requires a non-empty array of up to 100 scalar values.");
    }
    entry.value.forEach((value) => assertScalarFilterValue(value, field, operator));
  } else if (operator === "isNull" || operator === "isNotNull") {
    if (hasValue && entry.value !== null && entry.value !== undefined) {
      throw new QueryActionError("invalid_filter", `The ${operator} operator does not accept a non-null value.`);
    }
  } else {
    if (!hasValue) {
      throw new QueryActionError("invalid_filter", `The ${operator} operator requires a value.`);
    }
    assertScalarFilterValue(entry.value, field, operator);
  }
  return {
    field,
    column: mapping.properties[field].column,
    operator,
    ...(hasValue && operator !== "isNull" && operator !== "isNotNull" ? { value: entry.value } : {}),
  };
}

function assertScalarFilterValue(value, field, operator) {
  const valid = value === null
    || typeof value === "string"
    || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value));
  if (!valid) {
    throw new QueryActionError(
      "invalid_filter",
      `Filter ${field} with operator ${operator} requires a finite scalar value.`,
    );
  }
}

function normalizeFilters(filters, mapping, allowedFilterFields, label) {
  if (filters === undefined || filters === null) {
    return [];
  }
  if (!Array.isArray(filters)) {
    throw new QueryActionError("invalid_filter", `${label} must be an array.`);
  }
  if (filters.length > MAX_FILTERS) {
    throw new QueryActionError("too_many_filters", `${label} may contain at most ${MAX_FILTERS} entries.`);
  }
  return filters.map((entry, index) => normalizeFilter(entry, mapping, allowedFilterFields, `${label}[${index}]`));
}

function normalizeRequestedFields(fields, mapping) {
  if (fields === undefined) {
    return null;
  }
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new QueryActionError("invalid_fields", "fields must be a non-empty array of declared property names when supplied.");
  }
  if (fields.length > 50) {
    throw new QueryActionError("invalid_fields", "fields may contain at most 50 property names.");
  }
  const unique = [];
  const seen = new Set();
  fields.forEach((field) => {
    const name = normalizeToken(field);
    if (!name || !mapping.properties[name]) {
      throw new QueryActionError("unknown_field", `Requested field is not declared or bound: ${name || "<missing>"}`);
    }
    if (!seen.has(name)) {
      seen.add(name);
      unique.push(name);
    }
  });
  return unique;
}

function normalizeLimit(limit, limitCap) {
  if (limit === undefined || limit === null) {
    return Math.min(DEFAULT_QUERY_LIMIT, limitCap);
  }
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new QueryActionError("invalid_limit", "limit must be a positive integer.");
  }
  if (limit > limitCap) {
    throw new QueryActionError(
      "limit_exceeds_maximum",
      `limit exceeds the allowed maximum of ${limitCap}.`,
      { maximum: limitCap },
    );
  }
  return limit;
}

function normalizePolicyDecision(decision, mapping, requestedFields) {
  if (!isPlainObject(decision) || (decision.allow !== true && decision.allowed !== true)) {
    const reason = isPlainObject(decision) && typeof decision.reason === "string"
      ? decision.reason
      : "Query access was not granted by policy.";
    throw new QueryActionError(
      "policy_denied",
      reason,
      isPlainObject(decision) && decision.code ? { policyCode: decision.code } : undefined,
    );
  }
  const rawFields = decision.fields;
  if (!Array.isArray(rawFields)) {
    throw new QueryActionError("invalid_policy_decision", "Policy fields must be an array of declared property names.");
  }
  const authorized = new Set();
  rawFields.forEach((field) => {
    if (typeof field !== "string" || !mapping.properties[field]) {
      throw new QueryActionError("invalid_policy_decision", `Policy authorized an unknown field: ${field}`);
    }
    authorized.add(field);
  });
  if (requestedFields) {
    const denied = requestedFields.filter((field) => !authorized.has(field));
    if (denied.length) {
      throw new QueryActionError(
        "field_not_authorized",
        `Field not authorized by policy: ${denied.join(", ")}`,
        { fields: denied },
      );
    }
  }
  const rawFilterFields = decision.filterFields === undefined
    ? Array.from(authorized)
    : decision.filterFields;
  if (!Array.isArray(rawFilterFields)) {
    throw new QueryActionError("invalid_policy_decision", "Policy filterFields must be an array.");
  }
  // `fields` controls projection. `filterFields` independently authorizes
  // predicates, so policy may allow filtering on a declared field that is not
  // returned in rows. When omitted, filtering defaults to projected fields.
  const filterFields = new Set();
  rawFilterFields.forEach((field) => {
    if (typeof field !== "string" || !mapping.properties[field]) {
      throw new QueryActionError("invalid_policy_decision", `Policy authorized filtering on an unknown field: ${field}`);
    }
    filterFields.add(field);
  });
  const rawOrderFields = decision.orderFields === undefined ? Array.from(authorized) : decision.orderFields;
  if (!Array.isArray(rawOrderFields)) {
    throw new QueryActionError("invalid_policy_decision", "Policy orderFields must be an array of declared property names.");
  }
  const orderFields = new Set();
  rawOrderFields.forEach((field) => {
    if (typeof field !== "string" || !mapping.properties[field]) {
      throw new QueryActionError("invalid_policy_decision", "Policy authorized ordering on an unknown field: " + field);
    }
    orderFields.add(field);
  });
  const policyMaxLimit = decision.maxLimit === undefined
    ? MAX_QUERY_LIMIT
    : Number(decision.maxLimit);
  if (!Number.isSafeInteger(policyMaxLimit) || policyMaxLimit < 1) {
    throw new QueryActionError("invalid_policy_decision", "Policy maxLimit must be a positive integer.");
  }
  return {
    authorized,
    filterFields,
    orderFields,
    maxLimit: Math.min(MAX_QUERY_LIMIT, policyMaxLimit),
    rowFilters: decision.rowFilters,
  };
}

function normalizeActionDefinition(definition) {
  if (!isPlainObject(definition)
    || typeof definition.id !== "string" || !definition.id.trim()
    || typeof definition.typeId !== "string" || !definition.typeId.trim()
    || typeof definition.adapter !== "string" || !definition.adapter.trim()) {
    throw new QueryActionError("invalid_action_definition", "Registered actions require id, typeId, and adapter.");
  }
  const schema = isPlainObject(definition.parameters) ? definition.parameters : {};
  const properties = isPlainObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (required.some((name) => typeof name !== "string" || !Object.hasOwn(properties, name))) {
    throw new QueryActionError("invalid_action_definition", "Required parameters must name declared properties.");
  }
  return {
    id: definition.id.trim(),
    typeId: definition.typeId.trim(),
    adapter: definition.adapter.trim(),
    title: typeof definition.title === "string" ? definition.title : definition.id,
    description: typeof definition.description === "string" ? definition.description : "",
    parameters: { properties, required: Array.from(new Set(required)) },
    ...(definition.constraints === undefined ? {} : { constraints: definition.constraints }),
  };
}

function validateActionInputs(definition, inputs) {
  if (!isPlainObject(inputs)) {
    throw new QueryActionError("invalid_action_inputs", "Action inputs must be an object.");
  }
  const properties = definition.parameters.properties;
  const allowed = new Set(Object.keys(properties));
  const unknown = Object.keys(inputs).filter((key) => !allowed.has(key));
  if (unknown.length) {
    throw new QueryActionError("unknown_action_input", "Unknown action input(s): " + unknown.join(", "));
  }
  const missing = definition.parameters.required.filter((key) => !Object.hasOwn(inputs, key));
  if (missing.length) {
    throw new QueryActionError("missing_action_input", "Missing required action input(s): " + missing.join(", "));
  }
  Object.entries(inputs).forEach(([key, value]) => {
    const spec = properties[key];
    if (!isPlainObject(spec)) {
      throw new QueryActionError("invalid_action_definition", "Action input " + key + " has an invalid schema.");
    }
    const types = Array.isArray(spec.type) ? spec.type : [spec.type];
    const matches = types.some((type) => (
      (type === "string" && typeof value === "string")
      || (type === "integer" && Number.isSafeInteger(value))
      || (type === "number" && typeof value === "number" && Number.isFinite(value))
      || (type === "boolean" && typeof value === "boolean")
      || (type === "null" && value === null)
      || (type === "object" && isPlainObject(value))
      || (type === "array" && Array.isArray(value))
    ));
    if (!matches) {
      throw new QueryActionError("invalid_action_input", "Action input " + key + " has the wrong type.");
    }
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
      throw new QueryActionError("invalid_action_input", "Action input " + key + " is outside its allowed values.");
    }
    if (typeof value === "string" && spec.maxLength !== undefined && value.length > spec.maxLength) {
      throw new QueryActionError("invalid_action_input", "Action input " + key + " is too long.");
    }
    if (typeof value === "string" && spec.minLength !== undefined && value.length < spec.minLength) {
      throw new QueryActionError("invalid_action_input", "Action input " + key + " is too short.");
    }
    if (typeof value === "number" && spec.minimum !== undefined && value < spec.minimum) {
      throw new QueryActionError("invalid_action_input", "Action input " + key + " is below its minimum.");
    }
    if (typeof value === "number" && spec.maximum !== undefined && value > spec.maximum) {
      throw new QueryActionError("invalid_action_input", "Action input " + key + " exceeds its maximum.");
    }
    if (Array.isArray(value)) {
      if (spec.minItems !== undefined && value.length < spec.minItems) {
        throw new QueryActionError("invalid_action_input", "Action input " + key + " has too few items.");
      }
      if (spec.maxItems !== undefined && value.length > spec.maxItems) {
        throw new QueryActionError("invalid_action_input", "Action input " + key + " has too many items.");
      }
    }
  });
  return JSON.parse(canonicalJson(inputs));
}

function normalizeActionPolicy(decision) {
  if (!isPlainObject(decision) || (decision.allow !== true && decision.allowed !== true)) {
    throw new QueryActionError(
      "action_policy_denied",
      isPlainObject(decision) && typeof decision.reason === "string"
        ? decision.reason
        : "Action access was not granted by policy.",
    );
  }
}

function normalizeObjectVersion(object) {
  if (object && typeof object.version === "string" && object.version) return object.version;
  if (object && Number.isSafeInteger(object.version)) return String(object.version);
  return sha256Hex(canonicalJson(object));
}

function operationKey(principal, actionId, idempotencyKey) {
  return sha256Hex(canonicalJson([principal, actionId, idempotencyKey]));
}

function safeActionErrorCode(value, fallback) {
  if (typeof value === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)) return value;
  return fallback || "adapter_failed";
}

function isTerminalActionStatus(status) {
  return TERMINAL_ACTION_STATUSES.has(status);
}

function normalizeRequiredApprovals(preview) {
  if (!isPlainObject(preview)) return [];
  const raw = Object.hasOwn(preview, "requiredApprovals")
    ? preview.requiredApprovals
    : isPlainObject(preview.impact) && Object.hasOwn(preview.impact, "requiredApprovals")
      ? preview.impact.requiredApprovals
      : undefined;
  if (Array.isArray(raw)) return raw.slice();
  if (raw === undefined || raw === null || raw === false || raw === "") return [];
  return [raw];
}

function reconcileReplayStatus(recordedStatus, operationStatus) {
  if (isTerminalActionStatus(operationStatus)) return operationStatus;
  if (isTerminalActionStatus(recordedStatus)) return recordedStatus;
  return operationStatus || recordedStatus || "accepted";
}

function actionResponse(operation, replayed) {
  return {
    operationId: operation.operationId,
    actionId: operation.actionId,
    objectId: operation.objectId,
    status: operation.status,
    replayed: Boolean(replayed),
  };
}

class QueryActionService {
  constructor(dependencies) {
    const deps = dependencies || {};
    this.getIndex = typeof deps.getIndex === "function"
      ? deps.getIndex
      : () => deps.index;
    this.queryRepository = deps.queryRepository;
    this.policy = deps.policy;
    this.auditStore = deps.auditStore;
    this.clock = typeof deps.clock === "function"
      ? deps.clock
      : () => (deps.clock instanceof Date ? new Date(deps.clock.getTime()) : new Date());
    this.principal = deps.principal;
    this.principalProvider = deps.principalProvider;
    this.cursorCodec = buildCursorCodec(deps.cursorSecret);
    this.actionDefinitions = Array.isArray(deps.actionDefinitions)
      ? deps.actionDefinitions.map(normalizeActionDefinition)
      : [];
    this.actionAdapters = isPlainObject(deps.actionAdapters) ? deps.actionAdapters : {};
    this.objectRepository = deps.objectRepository;
    this.provenanceProvider = deps.provenanceProvider;
    this.actionAuditStore = deps.actionAuditStore || deps.auditStore;
    this.actionStateStore = deps.actionStateStore;
    this.previewTtlMs = Number.isSafeInteger(deps.previewTtlMs) && deps.previewTtlMs > 0
      ? Math.min(deps.previewTtlMs, 15 * 60 * 1000)
      : 60 * 1000;
    this.actionQueue = Promise.resolve();
  }

  principalFor(context) {
    const ctx = context || {};
    if (typeof this.principalProvider === "function") {
      const value = this.principalProvider(ctx);
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
    if (typeof ctx.principal === "string" && ctx.principal.trim()) {
      return ctx.principal.trim();
    }
    if (typeof this.principal === "string" && this.principal.trim()) {
      return this.principal.trim();
    }
    throw new QueryActionError("principal_required", "A server-derived authenticated principal is required.");
  }

  resolveIndex() {
    const index = this.getIndex();
    if (!index || !Array.isArray(index.concepts)) {
      throw new QueryActionError("index_unavailable", "The OKF index is not available.");
    }
    return index;
  }

  async queryObjects(args, context) {
    const input = args === undefined ? {} : args;
    assertAllowedInputKeys(input, ["typeId", "fields", "filters", "limit", "cursor"], "query_objects");
    const principal = this.principalFor(context);
    const typeId = normalizeToken(input.typeId);
    if (!typeId) {
      throw new QueryActionError("invalid_request", "typeId is required.");
    }
    const index = this.resolveIndex();
    const mapping = normalizeObjectDefinition(index, typeId);
    const requestedFields = normalizeRequestedFields(input.fields, mapping);

    requireMethod(this.policy, "authorizeQuery", "policy_unavailable", "Query policy");
    const decision = await this.policy.authorizeQuery({
      principal,
      operation: "query_objects",
      typeId,
      object: {
        typeId: mapping.typeId,
        title: mapping.title,
        uri: mapping.uri,
        bundle: mapping.bundle,
      },
      fields: requestedFields,
      filters: Array.isArray(input.filters) ? input.filters : [],
    });
    const policy = normalizePolicyDecision(decision, mapping, requestedFields);
    if (!policy.orderFields.has(mapping.key)) {
      throw new QueryActionError(
        "ordering_field_not_authorized",
        "The object key is not authorized for deterministic query ordering.",
        { field: mapping.key },
      );
    }
    const userFilters = normalizeFilters(
      input.filters,
      mapping,
      policy.filterFields,
      "filters",
    );
    // Server-generated row filters are trusted policy decisions and may use any
    // declared bound field, including fields that are neither projected nor
    // exposed as user-filterable.
    const rowFilters = normalizeFilters(
      policy.rowFilters,
      mapping,
      new Set(Object.keys(mapping.properties)),
      "policy.rowFilters",
    );
    const limit = normalizeLimit(input.limit, policy.maxLimit);
    const selectedFields = (requestedFields || Array.from(policy.authorized)).map((field) => ({
      property: field,
      column: mapping.properties[field].column,
      type: mapping.properties[field].type,
    }));
    if (selectedFields.length === 0) {
      throw new QueryActionError("no_authorized_fields", `No fields are authorized for querying ${typeId}.`);
    }
    const orderProperty = mapping.key;
    const orderBy = {
      property: orderProperty,
      column: mapping.properties[orderProperty].column,
    };
    const scope = sha256Hex(canonicalJson({
      typeId,
      mapping: {
        uri: mapping.uri,
        bundle: mapping.bundle,
        source: mapping.source,
        dataset: mapping.dataset,
        key: mapping.key,
        fields: Object.fromEntries(Object.entries(mapping.properties).map(([name, field]) => [name, field.column])),
      },
      principal,
      fields: selectedFields.map((field) => field.property),
      userFilters,
      rowFilters,
      limit,
    }));
    let offset = 0;
    if (input.cursor !== undefined && input.cursor !== null && input.cursor !== "") {
      const payload = this.cursorCodec.decode(input.cursor);
      if (payload.scope !== scope) {
        throw new QueryActionError("cursor_mismatch", "Pagination cursor does not match this query, fields, filters, limit, or principal.");
      }
      offset = payload.offset;
    }

    requireMethod(this.queryRepository, "query", "query_repository_unavailable", "Query repository");
    const plan = {
      operation: "query_objects",
      typeId: mapping.typeId,
      source: mapping.source,
      dataset: mapping.dataset,
      principal,
      fields: selectedFields,
      filters: userFilters,
      rowFilters,
      orderBy,
      limit: limit + 1,
      offset,
    };
    let result;
    try {
      result = await this.queryRepository.query(plan);
    } catch (error) {
      if (error instanceof QueryActionError) {
        throw error;
      }
      throw new QueryActionError(
        "query_repository_failed",
        error && error.message ? error.message : "Query repository failed.",
      );
    }
    if (!isPlainObject(result) || !Array.isArray(result.rows)) {
      throw new QueryActionError("query_repository_invalid_response", "Query repository must return an object with a rows array.");
    }
    const hasMore = result.rows.length > limit;
    const pageRows = result.rows.slice(0, limit).map((row) => {
      if (!isPlainObject(row)) {
        throw new QueryActionError("query_repository_invalid_response", "Query repository returned a non-object row.");
      }
      const clean = {};
      selectedFields.forEach((field) => {
        clean[field.property] = Object.prototype.hasOwnProperty.call(row, field.property)
          ? row[field.property]
          : null;
      });
      return clean;
    });
    const nextCursor = hasMore
      ? this.cursorCodec.encode({ v: 1, scope, offset: offset + limit })
      : null;
    return {
      operation: "query_objects",
      principal,
      objectType: {
        id: mapping.typeId,
        title: mapping.title,
        uri: mapping.uri,
        bundle: mapping.bundle,
      },
      fields: selectedFields.map((field) => field.property),
      rows: pageRows,
      count: pageRows.length,
      limit,
      hasMore,
      nextCursor,
    };
  }

  requireActionPolicy(method) {
    requireMethod(this.policy, method, "policy_unavailable", "Action policy");
  }

  actionDefinition(actionId) {
    const matches = this.actionDefinitions.filter((entry) => entry.id === actionId);
    if (matches.length !== 1) {
      throw new QueryActionError(matches.length ? "ambiguous_action" : "unknown_action", "Unknown or ambiguous registered action: " + actionId);
    }
    return matches[0];
  }

  actionAdapterFor(definition) {
    const adapter = this.actionAdapters[definition.adapter];
    if (!adapter || typeof adapter.preview !== "function" || typeof adapter.execute !== "function") {
      throw new QueryActionError("action_adapter_unavailable", "Action adapter is not registered: " + definition.adapter);
    }
    return adapter;
  }

  async getActionObject(typeId, objectId) {
    requireMethod(this.objectRepository, "get", "object_repository_unavailable", "Object repository");
    const object = await this.objectRepository.get({ typeId, objectId });
    if (!isPlainObject(object) || !isPlainObject(object.values)) {
      throw new QueryActionError("object_not_found", "Object " + objectId + " of type " + typeId + " was not found.");
    }
    if (object.typeId !== typeId || object.objectId !== objectId) {
      throw new QueryActionError("object_repository_invalid_response", "Object repository returned an identity mismatch.");
    }
    return object;
  }

  validatePreviewInputsForExecution(preview, definition) {
    if (preview.typeId !== definition.typeId) {
      throw new QueryActionError("invalid_preview", "Action preview does not match the registered action type.");
    }
    const inputs = validateActionInputs(definition, preview.inputs);
    const inputDigest = sha256Hex(canonicalJson(inputs));
    if (typeof preview.inputDigest !== "string" || preview.inputDigest !== inputDigest) {
      throw new QueryActionError(
        "preview_input_mismatch",
        "Action preview inputs do not match the authorized input digest.",
      );
    }
    return inputs;
  }

  assertPreviewNotExpired(preview, now) {
    const expiresAt = Date.parse(preview.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) {
      throw new QueryActionError("preview_expired", "Action preview has expired; create a new preview.");
    }
  }

  async getCurrentActionObject(preview, definition) {
    const object = await this.getActionObject(definition.typeId, preview.objectId);
    if (normalizeObjectVersion(object) !== preview.objectVersion) {
      throw new QueryActionError("preview_stale", "Object changed after preview; create a new preview.");
    }
    return object;
  }

  async audit(entry) {
    requireMethod(this.actionAuditStore, "append", "audit_unavailable", "Action audit store");
    await this.actionAuditStore.append(Object.assign({ at: this.clock().toISOString() }, entry));
  }

  requireActionAudit() {
    requireMethod(this.actionAuditStore, "append", "audit_unavailable", "Action audit store");
    return this.actionAuditStore;
  }

  requireActionState(methods) {
    const store = this.actionStateStore;
    if (!store) {
      throw new QueryActionError("action_state_store_unavailable", "A durable action state store is required for preview, execute, and status operations.");
    }
    (methods || []).forEach((method) => {
      requireMethod(store, method, "action_state_store_unavailable", "Action state store");
    });
    return store;
  }

  async authorizeAction(method, operation, principal, definition, object, inputs) {
    this.requireActionPolicy(method);
    const decision = await this.policy[method]({
      principal,
      operation,
      action: { id: definition.id, typeId: definition.typeId, adapter: definition.adapter },
      object: {
        typeId: object.typeId,
        objectId: object.objectId,
        version: normalizeObjectVersion(object),
        values: object.values,
      },
      inputs,
    });
    normalizeActionPolicy(decision);
    return decision;
  }

  async authorizeActionExecution(operation, principal, definition, object, inputs, preview, digest) {
    this.requireActionPolicy("authorizeActionExecution");
    const requiredApprovals = normalizeRequiredApprovals(preview);
    const decision = await this.policy.authorizeActionExecution({
      principal,
      operation,
      action: { id: definition.id, typeId: definition.typeId, adapter: definition.adapter },
      object: {
        typeId: object.typeId,
        objectId: object.objectId,
        version: normalizeObjectVersion(object),
        values: object.values,
      },
      inputs,
      previewId: preview.previewId,
      digest,
      previewDigest: digest,
      inputDigest: preview.inputDigest,
      requiredApprovals,
      preview: {
        previewId: preview.previewId,
        digest,
        previewDigest: digest,
        inputDigest: preview.inputDigest,
        objectVersion: preview.objectVersion,
        expiresAt: preview.expiresAt,
        requiredApprovals,
      },
    });
    if (requiredApprovals.length > 0) {
      const explicitlyDenied = !isPlainObject(decision)
        || decision.allow === false
        || decision.allowed === false
        || decision.approved !== true;
      if (explicitlyDenied) {
        throw new QueryActionError(
          "action_policy_denied",
          isPlainObject(decision) && typeof decision.reason === "string"
            ? decision.reason
            : "Action execution requires explicit policy approval.",
          { requiredApprovals },
        );
      }
      return decision;
    }
    normalizeActionPolicy(decision);
    return decision;
  }

  async authorizeOperationStatus(principal, operation) {
    requireMethod(this.policy, "authorizeActionStatus", "policy_unavailable", "Action status policy");
    const decision = await this.policy.authorizeActionStatus({
      principal,
      operation: {
        operationId: operation.operationId,
        actionId: operation.actionId,
        objectId: operation.objectId,
        status: operation.status,
      },
    });
    normalizeActionPolicy(decision);
  }

  async listActions(args, context) {
    const input = args === undefined ? {} : args;
    assertAllowedInputKeys(input, ["typeId", "objectId"], "list_actions");
    const principal = this.principalFor(context);
    const typeId = normalizeToken(input.typeId);
    const objectId = normalizeToken(input.objectId);
    if (!typeId || !objectId) {
      throw new QueryActionError("invalid_request", "typeId and objectId are required.");
    }
    const object = await this.getActionObject(typeId, objectId);
    this.requireActionPolicy("authorizeAction");
    const actions = [];
    for (const definition of this.actionDefinitions.filter((entry) => entry.typeId === typeId)) {
      const adapter = this.actionAdapters[definition.adapter];
      if (!adapter || typeof adapter.preview !== "function" || typeof adapter.execute !== "function") continue;
      try {
        await this.authorizeAction("authorizeAction", "list_actions", principal, definition, object);
        const availability = typeof adapter.check === "function"
          ? await adapter.check({ actionId: definition.id, object, principal })
          : { allowed: true };
        actions.push({
          id: definition.id,
          title: definition.title,
          description: definition.description,
          parameters: definition.parameters,
          constraints: definition.constraints,
          available: Boolean(availability && availability.allowed === true),
          ...(!availability || availability.allowed !== true
            ? { reason: availability && availability.reason || "Action preconditions are not met." }
            : {}),
        });
      } catch (error) {
        if (!(error instanceof QueryActionError) || error.code !== "action_policy_denied") throw error;
      }
    }
    return { typeId, objectId, objectVersion: normalizeObjectVersion(object), actions };
  }

  async previewAction(args, context) {
    const input = args === undefined ? {} : args;
    assertAllowedInputKeys(input, ["actionId", "objectId", "inputs"], "preview_action");
    const principal = this.principalFor(context);
    const actionId = normalizeToken(input.actionId);
    const definition = this.actionDefinition(actionId);
    const objectId = normalizeToken(input.objectId);
    if (!objectId) throw new QueryActionError("invalid_request", "objectId is required.");
    const inputs = validateActionInputs(definition, input.inputs === undefined ? {} : input.inputs);
    const object = await this.getActionObject(definition.typeId, objectId);
    await this.authorizeAction("authorizeAction", "preview_action", principal, definition, object, inputs);
    const stateStore = this.requireActionState(["putPreview", "getPreview"]);
    this.requireActionAudit();
    const adapter = this.actionAdapterFor(definition);
    if (typeof adapter.check === "function") {
      const check = await adapter.check({ actionId, object, inputs, principal });
      if (!check || check.allowed !== true) {
        throw new QueryActionError("action_precondition_failed", check && check.reason || "Action preconditions are not met.");
      }
    }
    const impact = await adapter.preview({ actionId, object, inputs, principal });
    if (!isPlainObject(impact)) {
      throw new QueryActionError("action_adapter_invalid_response", "Action adapter preview must return an object.");
    }
    if (Object.hasOwn(impact, "requiredApprovals") && !Array.isArray(impact.requiredApprovals)) {
      throw new QueryActionError(
        "action_adapter_invalid_response",
        "Action adapter preview requiredApprovals must be an array.",
      );
    }
    const requiredApprovals = Array.isArray(impact.requiredApprovals) ? impact.requiredApprovals.slice() : [];
    const now = this.clock();
    const record = {
      previewId: crypto.randomUUID(),
      actionId,
      typeId: definition.typeId,
      objectId,
      principal,
      objectVersion: normalizeObjectVersion(object),
      inputs,
      inputDigest: sha256Hex(canonicalJson(inputs)),
      impact,
      requiredApprovals,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.previewTtlMs).toISOString(),
    };
    await this.audit({ principal, actionId, objectId, event: "preview_created", previewId: record.previewId, inputDigest: record.inputDigest });
    await stateStore.putPreview(record);
    return {
      previewId: record.previewId,
      actionId,
      objectId,
      objectVersion: record.objectVersion,
      inputDigest: record.inputDigest,
      impact,
      expiresAt: record.expiresAt,
      requiredApprovals,
    };
  }

  async replayIdempotentResult(stateStore, principal, record, expectedDigest) {
    if (!record || record.payloadDigest !== expectedDigest) {
      throw new QueryActionError("idempotency_conflict", "Idempotency key was used with a different action preview.");
    }
    if (!isPlainObject(record.result)) {
      throw new QueryActionError("action_state_store_invalid_response", "Idempotency record has an invalid result.");
    }
    let result = Object.assign({}, record.result);
    if (typeof stateStore.getOperation === "function" && typeof result.operationId === "string") {
      const operation = await stateStore.getOperation(result.operationId);
      if (operation) {
        if (operation.principal !== principal) {
          throw new QueryActionError("operation_not_found", "Operation was not found for this principal.");
        }
        result = Object.assign({}, result, {
          operationId: operation.operationId,
          actionId: operation.actionId,
          objectId: operation.objectId,
          status: reconcileReplayStatus(result.status, operation.status),
        });
      }
    }
    await this.authorizeOperationStatus(principal, result);
    return Object.assign({}, result, { replayed: true });
  }

  async appendAuditBestEffort(entry) {
    try {
      await this.audit(entry);
    } catch (_error) {
      // The operation and idempotency records already carry the durable failed state.
    }
  }

  async finalizeFailedOperation(stateStore, operation, error, previewId, stage) {
    const fallback = stage === "audit_started" ? "audit_start_failed" : "action_execution_failed";
    const failed = Object.assign({}, operation, {
      status: "failed",
      error: safeActionErrorCode(error && error.code, fallback),
      updatedAt: this.clock().toISOString(),
    });
    let saved = await stateStore.putOperation(failed);
    if ((!saved || typeof saved !== "object") && typeof stateStore.getOperation === "function") {
      saved = await stateStore.getOperation(operation.operationId);
    }
    if (!saved || typeof saved !== "object") saved = failed;
    await this.appendAuditBestEffort({
      principal: operation.principal,
      actionId: operation.actionId,
      objectId: operation.objectId,
      event: "action_execution_failed",
      operationId: operation.operationId,
      previewId,
      error: saved.error,
      stage,
    });
    return saved;
  }

  async executeAction(args, context) {
    const input = args === undefined ? {} : args;
    assertAllowedInputKeys(input, ["previewId", "idempotencyKey"], "execute_action");
    const principal = this.principalFor(context);
    const previewId = normalizeToken(input.previewId);
    const idempotencyKey = normalizeToken(input.idempotencyKey);
    if (!previewId) throw new QueryActionError("preview_required", "previewId is required.");
    if (!idempotencyKey || idempotencyKey.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
      throw new QueryActionError("idempotency_key_required", "idempotencyKey must be 1-128 safe ASCII characters.");
    }
    this.requireActionAudit();
    const run = async () => {
      const stateStore = this.requireActionState([
        "getPreview", "getIdempotency", "claimIdempotency", "putIdempotency", "putOperation",
      ]);
      const preview = await stateStore.getPreview(previewId);
      if (!preview || preview.principal !== principal) {
        throw new QueryActionError("preview_not_found", "Action preview was not found for this principal.");
      }
      const definition = this.actionDefinition(preview.actionId);
      const digest = sha256Hex(canonicalJson({ previewId, inputDigest: preview.inputDigest }));
      const key = operationKey(principal, definition.id, idempotencyKey);
      const previous = await stateStore.getIdempotency(key);
      if (previous) {
        return this.replayIdempotentResult(stateStore, principal, previous, digest);
      }

      const inputs = this.validatePreviewInputsForExecution(preview, definition);
      this.assertPreviewNotExpired(preview, this.clock());
      let object = await this.getCurrentActionObject(preview, definition);
      await this.authorizeAction("authorizeAction", "execute_action", principal, definition, object, inputs);
      await this.authorizeActionExecution("execute_action", principal, definition, object, inputs, preview, digest);
      const adapter = this.actionAdapterFor(definition);
      if (typeof adapter.check === "function") {
        const check = await adapter.check({ actionId: definition.id, object, inputs, principal });
        if (!check || check.allowed !== true) {
          throw new QueryActionError("action_precondition_failed", check && check.reason || "Action preconditions are not met.");
        }
      }

      // Repeat the execution fence immediately before claiming the preview.
      this.validatePreviewInputsForExecution(preview, definition);
      this.assertPreviewNotExpired(preview, this.clock());
      object = await this.getCurrentActionObject(preview, definition);

      const operationId = crypto.randomUUID();
      const claimedAt = this.clock().toISOString();
      const operation = {
        operationId,
        previewId,
        previewDigest: digest,
        actionId: definition.id,
        typeId: definition.typeId,
        objectId: preview.objectId,
        principal,
        status: "accepted",
        requiredApprovals: normalizeRequiredApprovals(preview),
        createdAt: claimedAt,
        updatedAt: claimedAt,
      };
      const accepted = actionResponse(operation, false);
      await this.audit({
        principal,
        actionId: definition.id,
        objectId: preview.objectId,
        event: "action_execution_requested",
        operationId,
        previewId,
        idempotencyKeyHash: key,
      });
      const claim = await stateStore.claimIdempotency(key, {
        payloadDigest: digest,
        previewId,
        result: accepted,
        operation,
      });
      if (!claim || claim.claimed !== true) {
        if (claim && claim.record) {
          return this.replayIdempotentResult(stateStore, principal, claim.record, digest);
        }
        if (claim && claim.conflict && claim.reason === "preview_already_consumed") {
          throw new QueryActionError(
            "idempotency_conflict",
            "Action preview was already consumed with a different idempotency key.",
            { previewId, reason: claim.reason },
          );
        }
        throw new QueryActionError("idempotency_conflict", "Idempotency key was claimed for a different action preview.");
      }

      try {
        await this.audit({
          principal,
          actionId: definition.id,
          objectId: preview.objectId,
          event: "action_execution_started",
          operationId,
          previewId,
        });
      } catch (error) {
        const failed = await this.finalizeFailedOperation(stateStore, operation, error, previewId, "audit_started");
        return actionResponse(failed, false);
      }

      let executionInputs;
      let executionObject;
      try {
        executionInputs = this.validatePreviewInputsForExecution(preview, definition);
        this.assertPreviewNotExpired(preview, this.clock());
        executionObject = await this.getCurrentActionObject(preview, definition);
      } catch (error) {
        const failed = await this.finalizeFailedOperation(stateStore, operation, error, previewId, "execution_recheck");
        return actionResponse(failed, false);
      }

      let result;
      try {
        result = await adapter.execute({
          actionId: definition.id,
          object: executionObject,
          inputs: executionInputs,
          principal,
          idempotencyKey,
          operationId,
          preview: {
            previewId,
            objectVersion: preview.objectVersion,
            inputDigest: preview.inputDigest,
            requiredApprovals: normalizeRequiredApprovals(preview),
          },
        });
      } catch (error) {
        const failed = await this.finalizeFailedOperation(stateStore, operation, error, previewId, "adapter");
        return actionResponse(failed, false);
      }

      operation.status = result && ACTION_STATUSES.includes(result.status) ? result.status : "accepted";
      operation.result = result && result.result;
      operation.error = result && result.error ? safeActionErrorCode(result.error) : undefined;
      operation.updatedAt = this.clock().toISOString();
      let saved = await stateStore.putOperation(operation);
      if ((!saved || typeof saved !== "object") && typeof stateStore.getOperation === "function") {
        saved = await stateStore.getOperation(operationId);
      }
      if (!saved || typeof saved !== "object") saved = operation;
      const response = actionResponse(saved, false);
      await this.audit({
        principal,
        actionId: definition.id,
        objectId: preview.objectId,
        event: "action_execution_accepted",
        operationId,
        status: saved.status,
      });
      return response;
    };
    const current = this.actionQueue.then(run);
    this.actionQueue = current.catch(() => {});
    return current;
  }

  async getActionStatus(args, context) {
    const input = args === undefined ? {} : args;
    assertAllowedInputKeys(input, ["operationId"], "get_action_status");
    const principal = this.principalFor(context);
    const operationId = normalizeToken(input.operationId);
    if (!operationId) throw new QueryActionError("invalid_request", "operationId is required.");
    const stateStore = this.requireActionState(["getOperation", "putOperation"]);
    const operation = await stateStore.getOperation(operationId);
    if (!operation || operation.principal !== principal) {
      throw new QueryActionError("operation_not_found", "Operation was not found for this principal.");
    }
    await this.authorizeOperationStatus(principal, operation);
    let status = operation;
    if (!isTerminalActionStatus(operation.status)) {
      const definition = this.actionDefinition(operation.actionId);
      const adapter = this.actionAdapters[definition.adapter];
      if (adapter && typeof adapter.getStatus === "function") {
        const result = await adapter.getStatus({ operationId, principal, operation });
        if (isPlainObject(result)) {
          if (result.status !== undefined && !ACTION_STATUSES.includes(result.status)) {
            throw new QueryActionError("action_adapter_invalid_response", "Action adapter returned an unsupported operation status.");
          }
          const nextStatus = result.status || operation.status;
          const hasStatusChange = nextStatus !== operation.status;
          const hasResult = Object.hasOwn(result, "result");
          const hasError = Object.hasOwn(result, "error");
          if (hasStatusChange || hasResult || hasError) {
            status = Object.assign({}, operation, {
              status: nextStatus,
              ...(hasResult ? { result: result.result } : {}),
              ...(hasError ? { error: result.error ? safeActionErrorCode(result.error) : undefined } : {}),
              updatedAt: this.clock().toISOString(),
            });
          }
        }
      }
    }
    if (status !== operation) {
      let saved = await stateStore.putOperation(status);
      if ((!saved || typeof saved !== "object") && typeof stateStore.getOperation === "function") {
        saved = await stateStore.getOperation(operationId);
      }
      if (saved && typeof saved === "object") status = saved;
    }
    return {
      operationId,
      actionId: status.actionId,
      objectId: status.objectId,
      status: status.status,
      createdAt: status.createdAt,
      updatedAt: status.updatedAt,
      result: status.result,
      error: status.error ? safeActionErrorCode(status.error) : undefined,
    };
  }

  async getDataProvenance(args, context) {
    const input = args === undefined ? {} : args;
    assertAllowedInputKeys(input, ["typeId", "objectId", "resultId", "maxNodes"], "get_provenance");
    const principal = this.principalFor(context);
    const typeId = normalizeToken(input.typeId);
    const objectId = normalizeToken(input.objectId);
    const resultId = normalizeToken(input.resultId);
    if ((!typeId || !objectId) && !resultId) {
      throw new QueryActionError("invalid_request", "Provide typeId and objectId, or resultId.");
    }
    if (resultId && (typeId || objectId)) {
      throw new QueryActionError("invalid_request", "Provide resultId separately from typeId and objectId.");
    }
    const maxNodes = input.maxNodes === undefined ? 100 : input.maxNodes;
    if (!Number.isSafeInteger(maxNodes) || maxNodes < 1) {
      throw new QueryActionError("invalid_request", "maxNodes must be a positive integer.");
    }
    const boundedMaxNodes = Math.min(maxNodes, 500);
    requireMethod(this.policy, "authorizeProvenance", "policy_unavailable", "Provenance policy");
    const decision = await this.policy.authorizeProvenance({
      principal,
      operation: "get_provenance",
      typeId: typeId || undefined,
      objectId: objectId || undefined,
      resultId: resultId || undefined,
    });
    normalizeActionPolicy(decision);
    const provider = this.provenanceProvider;
    const method = resultId ? "getResultProvenance" : "getObjectProvenance";
    requireMethod(provider, method, "provenance_unavailable", "Data provenance provider");
    const result = await provider[method](resultId
      ? { principal, resultId, maxNodes: boundedMaxNodes }
      : { principal, typeId, objectId, maxNodes: boundedMaxNodes });
    if (!isPlainObject(result)) {
      throw new QueryActionError("provenance_invalid_response", "Provenance provider must return an object.");
    }
    const chain = Array.isArray(result.chain) ? result.chain.slice(0, boundedMaxNodes) : [];
    return Object.assign({}, result, {
      kind: resultId ? "computation_result" : "data_object",
      principal,
      chain,
      truncated: Boolean(result.truncated) || (Array.isArray(result.chain) && result.chain.length > chain.length),
    });
  }
}

function createQueryActionService(dependencies) {
  return new QueryActionService(dependencies);
}

module.exports = {
  DEFAULT_QUERY_LIMIT,
  MAX_QUERY_LIMIT,
  QueryActionError,
  QueryActionService,
  SUPPORTED_FILTER_OPERATORS,
  buildCursorCodec,
  canonicalJson,
  createQueryActionService,
  normalizeObjectDefinition,
  normalizeActionDefinition,
  sha256Hex,
  validateActionInputs,
};
