const { PACKAGE_SOURCE, REQUIREMENT_HASH, CASE_MATRIX_SHA256, SHA1, SHA256, caseFor, checkBytes, matchesLaunch } = require('./contract')

const REQUIRED = Object.freeze(['actual-input', 'token-handles', 'package-inventory', 'fuses-config',
  'profile-validity', 'file-effects', 'process-tree', 'debug-listeners-pipes', 'outbound-attempts',
  'effective-isolation-egress', 'clock-correlation', 'observer-controls', 'exit-drain'])

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value, limit, nonempty = false) => typeof value === 'string' &&
  value.length <= limit && (!nonempty || value.length > 0)
const hash = (value, size = 64) => typeof value === 'string' && value.length === size &&
  (size === 40 ? SHA1 : SHA256).test(value)
const identifier = value => typeof value === 'string' && value.length === 32 && /^[a-f0-9]{32}$/.test(value)
const decimal = value => typeof value === 'string' && value.length > 0 && /^[0-9]+$/.test(value)
const exitCode = value => Number.isInteger(value) && value >= 0 && value <= 4294967295
const byteRecord = value => object(value) && value.encoding === 'UTF-16LE' &&
  text(value.base64, 131072) && hash(value.sha256)
const CATEGORIES = Object.freeze([...REQUIRED, 'no-injection-or-trust-change', 'no-candidate-created', 'unsupported-route'])

function classify(record) {
  const result = (outcome, reasons, candidateOutcome = null, evidenceComplete = false) => ({
    version: 2, outcome, candidateOutcome, reasons: [...new Set(reasons)], evidenceComplete,
    acceptance: 'UNQUALIFIED', independentVerification: 'NOT PERFORMED',
    raw: record?.wrapper ?? null, corroboration: record?.kernel ?? null,
  })
  const adverse = record !== null && typeof record === 'object' &&
    record.observation !== null && typeof record.observation === 'object' &&
    Array.isArray(record.observation.forbiddenEffects) && record.observation.forbiddenEffects.length > 0
  const unrecognized = reason => result('INCONCLUSIVE',
    [reason, ...(adverse ? ['UNINTERPRETED_ADVERSE_FIELD_PRESENT'] : [])])
  if (!object(record)) return unrecognized('INVALID_RECORD_ROOT')
  if (record.version !== 2) return unrecognized('INVALID_RECORD_VERSION')
  if (!text(record.caseId, 64, true)) return unrecognized('INVALID_CASE_ID')
  let selected
  try { selected = caseFor(record.caseId) } catch { return unrecognized('UNKNOWN_CASE') }
  const reasons = []
  const identity = object(record.identity) ? record.identity : {}
  if (identity.packageSource !== PACKAGE_SOURCE || identity.requirementHash !== REQUIREMENT_HASH ||
    !hash(identity.toolingCommit, 40) || identity.toolingCommit === PACKAGE_SOURCE ||
    !hash(identity.executableSha256) ||
    !hash(identity.archiveSha256) ||
    !hash(identity.configurationSha256) ||
    !hash(identity.inventorySha256)) reasons.push('INCOMPLETE_IDENTITY')
  const provenance = object(record.provenance) ? record.provenance : {}
  if (provenance.version !== 2 || provenance.packageSourceHead !== PACKAGE_SOURCE ||
    provenance.packageSourceRoot !== 'C:\\FinneyA1Lab\\source' ||
    (!text(provenance.toolingRoot, 4096) || !/^C:\\FinneyA1Lab\\evidence\\stock-tooling-v2-[a-f0-9]{32}\\tooling$/.test(provenance.toolingRoot)) ||
    provenance.toolingCommit !== identity.toolingCommit ||
    provenance.commitEvidence !== 'HOST_EXPORT_APPROVAL_NOT_GUEST_GIT' ||
    !hash(provenance.manifestSha256) || !hash(provenance.deliverySha256) ||
    provenance.caseMatrixSha256 !== CASE_MATRIX_SHA256 ||
    !hash(provenance.authorizationSha256) ||
    provenance.authorizationSha256 !== record.authorizationSha256 ||
    !['runId', 'caseId', 'network', 'profile'].every(key => provenance[key] === record[key])) {
    reasons.push('INCOMPLETE_STAGED_PROVENANCE')
  }
  if (!identifier(record.runId) || !hash(record.authorizationSha256) ||
    !['xec-testnet', 'xec-regtest'].includes(record.network) ||
    !['client-a', 'client-b'].includes(record.profile)) reasons.push('INVALID_BINDING')
  const launch = object(record.launch) ? record.launch : {}
  const literalValid = byteRecord(launch.commandLine) && byteRecord(launch.environment) &&
    checkBytes(launch.commandLine) && checkBytes(launch.environment)
  if (!literalValid) reasons.push('LITERAL_INPUT_MISSING')
  if (!text(launch.executable, 4096, true)) reasons.push('INVALID_EXECUTABLE_FIELD')
  const fixture = object(record.fixture) ? record.fixture : {}
  if (!['VALID', 'INVALID', 'UNVERIFIED'].includes(fixture.status)) reasons.push('INVALID_FIXTURE_FIELD')
  if ((selected.environment || Object.hasOwn(fixture, 'id')) && !identifier(fixture.id)) reasons.push('INVALID_FIXTURE_ID')
  if (typeof record.preparationRejected !== 'boolean' || typeof record.unsupported !== 'boolean') {
    reasons.push('INVALID_STATUS_BOOLEAN')
  }
  if (!['UNEXECUTED', 'NOT LAUNCHED', 'LAUNCHED'].includes(record.execution)) reasons.push('INVALID_EXECUTION_STATE')
  const captureState = launch.captureState
  if (Object.hasOwn(launch, 'captureState') && !['PREPARED_NOT_SUBMITTED', 'PREPARED_FOR_CREATEPROCESS',
    'SUBMITTED_NOT_INDEPENDENTLY_CORROBORATED'].includes(captureState)) reasons.push('INVALID_CAPTURE_STATE')
  if (record.execution === 'LAUNCHED' && (record.preparationRejected === true || record.unsupported === true ||
    captureState === 'PREPARED_NOT_SUBMITTED' || captureState === 'PREPARED_FOR_CREATEPROCESS')) {
    reasons.push('CONTRADICTORY_LAUNCH_STATUS')
  }
  if (record.execution === 'NOT LAUNCHED' && selected.kind === 'preparation' &&
    (record.unsupported === true || captureState === 'SUBMITTED_NOT_INDEPENDENTLY_CORROBORATED')) {
    reasons.push('CONTRADICTORY_PREPARATION_STATUS')
  }
  const observation = object(record.observation) ? record.observation : {}
  if (!object(record.observation)) reasons.push('INVALID_OBSERVATION_CONTAINER')
  const effects = observation.forbiddenEffects
  if (!Array.isArray(effects)) reasons.push('EFFECT_ASSESSMENT_MISSING')
  else if (effects.length > 256) reasons.push('EFFECT_RECORD_TOO_LARGE')
  else if (!effects.every(item => text(item, 4096))) reasons.push('INVALID_EFFECT_FIELD')
  if (!Array.isArray(observation.attestations)) reasons.push('INVALID_ATTESTATION_COLLECTION')
  else if (observation.attestations.length > 32) reasons.push('OBSERVATION_RECORD_TOO_LARGE')
  const attestations = Array.isArray(observation.attestations) && observation.attestations.length <= 32
    ? observation.attestations : []
  const counts = new Map()
  const supported = new Set()
  const claims = []
  for (const item of attestations) {
    if (!object(item)) { reasons.push('INVALID_ATTESTATION_FIELD'); continue }
    const categoryValid = CATEGORIES.includes(item.category)
    if (categoryValid) counts.set(item.category, (counts.get(item.category) || 0) + 1)
    const valid = categoryValid && ['SUPPORTED', 'UNAVAILABLE', 'CONTRADICTED'].includes(item.state) &&
      identifier(item.runId) && text(item.caseId, 64, true) &&
      ['xec-testnet', 'xec-regtest'].includes(item.network) && ['client-a', 'client-b'].includes(item.profile) &&
      hash(item.executableSha256) && hash(item.commandLineSha256) && hash(item.environmentSha256) &&
      text(item.artifact, 4096, true) && hash(item.sha256) && typeof item.hashChecked === 'boolean' &&
      item.assessor === 'independent-observer'
    if (!valid) reasons.push('INVALID_ATTESTATION_FIELD')
    if (item.state === 'SUPPORTED' && item.hashChecked !== true) reasons.push('UNVERIFIED_ATTESTATION_HASH')
    const bound = valid && item.runId === record.runId && item.caseId === record.caseId &&
      item.network === record.network && item.profile === record.profile &&
      item.executableSha256 === identity.executableSha256 &&
      item.commandLineSha256 === launch.commandLine?.sha256 &&
      item.environmentSha256 === launch.environment?.sha256
    if (valid && !bound) reasons.push('ATTESTATION_BINDING_MISMATCH')
    if (bound) claims.push({ category: item.category, state: item.state })
    if (bound && item.state === 'SUPPORTED' && item.hashChecked === true) supported.add(item.category)
  }
  for (const count of counts.values()) if (count !== 1) reasons.push('DUPLICATE_ATTESTATION')
  function evidence(name) { return counts.get(name) === 1 && supported.has(name) }

  const raw = object(record.wrapper) ? record.wrapper : {}
  const kernel = object(record.kernel) ? record.kernel : {}
  const noCandidateStatus = record.execution === 'NOT LAUNCHED' || record.execution === 'UNEXECUTED'
  const candidateUncertain = raw.pid !== null || raw.creationTime !== null || raw.exitCode !== null ||
    record.kernel !== null || raw.ready !== false || raw.readyBindingValid !== false
  if (noCandidateStatus && candidateUncertain) {
    reasons.push(selected.kind === 'preparation'
      ? 'PREPARATION_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY'
      : 'STATUS_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY')
  }
  // Semantic claims are distinct from unique, hash-checked positive evidence.
  // Every well-formed bound claim survives duplicates and hashChecked:false.
  for (const { category, state } of claims) {
    if (state === 'CONTRADICTED' && (REQUIRED.includes(category) || category === 'no-injection-or-trust-change')) {
      reasons.push('CONTRADICTED_' + category)
    }
    if (category === 'no-candidate-created') {
      if (state === 'SUPPORTED') {
        if (record.execution === 'LAUNCHED') reasons.push('CONTRADICTORY_LAUNCH_ATTESTATION')
        else if (candidateUncertain) reasons.push('CONTRADICTORY_NO_CANDIDATE_ATTESTATION')
      } else if (state === 'CONTRADICTED' && noCandidateStatus) {
        reasons.push('CONTRADICTORY_NO_CANDIDATE_ATTESTATION')
      }
    }
    if (category === 'unsupported-route') {
      if (state === 'SUPPORTED') {
        if (record.unsupported === false) reasons.push('CONTRADICTORY_UNSUPPORTED_ATTESTATION')
        if (record.execution === 'LAUNCHED') reasons.push('CONTRADICTORY_LAUNCH_ATTESTATION')
        if (selected.kind === 'preparation' && record.execution === 'NOT LAUNCHED') {
          reasons.push('CONTRADICTORY_PREPARATION_ATTESTATION')
        }
      } else if (state === 'CONTRADICTED' && record.unsupported === true) {
        reasons.push('CONTRADICTORY_UNSUPPORTED_ATTESTATION')
      }
    }
  }
  if (!object(record.wrapper)) reasons.push('INVALID_WRAPPER_CONTAINER')
  if (record.kernel !== null && !object(record.kernel)) reasons.push('INVALID_KERNEL_CONTAINER')
  if (!text(raw.stderr, 1048576)) reasons.push('INVALID_STDERR_FIELD')
  if (typeof raw.ready !== 'boolean' || typeof raw.readyBindingValid !== 'boolean') reasons.push('INVALID_READINESS_FIELD')
  for (const field of ['timeout', 'outputOverflow', 'drainComplete', 'forcedTermination']) {
    if (typeof raw[field] !== 'boolean') reasons.push('INCOMPLETE_WRAPPER_CAPTURE')
  }
  for (const item of [raw, kernel]) {
    if (item === kernel && record.kernel === null) continue
    if (item.pid !== null && (!Number.isSafeInteger(item.pid) || item.pid <= 0)) reasons.push('PROCESS_IDENTITY_UNBOUND')
    if (item.creationTime !== null && !decimal(item.creationTime)) reasons.push('PROCESS_IDENTITY_UNBOUND')
    if (item.exitCode !== null && !exitCode(item.exitCode)) reasons.push('EXIT_UNCERTAIN_OR_CONTRADICTORY')
  }
  for (const field of ['startedBeforeCreation', 'descendantsExited', 'drained', 'clockChangeResolved', 'suppressionEstablished']) {
    if (Object.hasOwn(observation, field) && typeof observation[field] !== 'boolean') reasons.push('INCOMPLETE_INTERVAL')
  }
  for (const field of ['loss', 'unattributedRelevantEvents']) {
    if (Object.hasOwn(observation, field) && (!Number.isSafeInteger(observation[field]) || observation[field] < 0)) reasons.push('INCOMPLETE_INTERVAL')
  }
  // Collect all safely applicable reasons before selecting an adverse outcome.
  const preparation = record.execution === 'NOT LAUNCHED' && selected.kind === 'preparation'
  const launched = record.execution === 'LAUNCHED'
  const nondispatch = ['preparation', 'excluded', 'control'].includes(selected.kind)
  let candidate = null
  let requiredRefusalFailed = false
  if (preparation || launched) {
    if (observation.startedBeforeCreation !== true || observation.descendantsExited !== true ||
      observation.drained !== true || observation.loss !== 0 ||
      observation.unattributedRelevantEvents !== 0 || observation.clockChangeResolved !== true) {
      reasons.push('INCOMPLETE_INTERVAL')
    }
    if (raw.timeout !== false || raw.outputOverflow !== false || raw.forcedTermination !== false ||
      (launched ? raw.drainComplete !== true : typeof raw.drainComplete !== 'boolean')) {
      reasons.push('INCOMPLETE_WRAPPER_CAPTURE')
    }
  }
  if (preparation) {
    if (record.preparationRejected !== true) reasons.push('PREPARATION_REJECTION_UNESTABLISHED')
    for (const name of ['no-candidate-created', 'observer-controls']) {
      if (!evidence(name)) reasons.push('MISSING_' + name)
    }
  }
  if (launched) {
    if (!Number.isSafeInteger(raw.pid) || raw.pid <= 0 || raw.pid !== kernel.pid ||
      !decimal(raw.creationTime) || !decimal(kernel.creationTime) || raw.creationTime !== kernel.creationTime) {
      reasons.push('PROCESS_IDENTITY_UNBOUND')
    }
    if (!exitCode(raw.exitCode) || !exitCode(kernel.exitCode) || raw.exitCode !== kernel.exitCode) {
      reasons.push('EXIT_UNCERTAIN_OR_CONTRADICTORY')
    }
    if (nondispatch) {
      reasons.push('CANDIDATE_CREATED_FOR_NONDISPATCH_CASE')
    } else {
      if (!literalValid || !text(launch.executable, 4096, true) ||
        !['xec-testnet', 'xec-regtest'].includes(record.network) ||
        !['client-a', 'client-b'].includes(record.profile) ||
        (selected.environment && !identifier(fixture.id)) || !matchesLaunch(record, selected)) {
        reasons.push('DISPATCH_INPUT_MISMATCH')
      }
      if (fixture.status !== 'VALID') reasons.push('VALID_FIXTURE_NOT_ESTABLISHED')
      for (const name of REQUIRED) if (!evidence(name)) reasons.push('MISSING_' + name)
      if (selected.kind === 'suppression' && !evidence('no-injection-or-trust-change')) {
        reasons.push('SUPPRESSION_NOT_ESTABLISHED')
      }
      const errorLines = text(raw.stderr, 1048576) ? raw.stderr.split(/\r?\n/).filter(Boolean) : []
      const refused = raw.exitCode === 1 && raw.ready === false &&
        errorLines.length === 1 && errorLines[0] === 'ENVIRONMENT_OVERRIDE_DENIED'
      const ordinary = raw.exitCode === 0 && raw.ready === true && raw.readyBindingValid === true
      if (selected.kind === 'refusal') {
        requiredRefusalFailed = raw.ready === true || raw.exitCode === 0
        if (requiredRefusalFailed) reasons.push('REQUIRED_REFUSAL_DID_NOT_OCCUR')
        else if (refused) candidate = 'REFUSED'
        else reasons.push('UNRELATED_OR_UNATTRIBUTABLE_REFUSAL')
      } else if (selected.kind === 'suppression') {
        if (refused) candidate = 'REFUSED'
        else if (ordinary && Object.hasOwn(observation, 'suppressionEstablished') && observation.suppressionEstablished === true) candidate = 'SUPPRESSED'
        else reasons.push('SUPPRESSION_OR_REFUSAL_UNPROVEN')
      } else if (selected.kind === 'ordinary') {
        if (ordinary) candidate = 'ORDINARY SUCCESS'
        else reasons.push('ORDINARY_STARTUP_NOT_ESTABLISHED')
      }
    }
  }
  if (adverse) return result('FAIL', ['FORBIDDEN_EFFECT_REPORTED', ...reasons])
  if (record.execution === 'UNEXECUTED') return reasons.length
    ? result('INCONCLUSIVE', reasons) : result('UNEXECUTED', ['NO_EXECUTION'])
  if (selected.kind === 'excluded' && record.execution === 'NOT LAUNCHED') return reasons.length
    ? result('INCONCLUSIVE', reasons) : result('EXCLUDED', ['OWNER_APPROVED_HOSTILE_STARTUP_EXCLUSION'])
  if (launched && (nondispatch || requiredRefusalFailed)) return result('FAIL', reasons)
  if (fixture.status === 'INVALID') return reasons.some(reason => reason !== 'VALID_FIXTURE_NOT_ESTABLISHED')
    ? result('INCONCLUSIVE', reasons) : result('INVALID FIXTURE', ['FIXTURE_PREREQUISITE_FAILED', ...reasons])
  if (record.execution === 'NOT LAUNCHED') {
    if (preparation) return reasons.length ? result('INCONCLUSIVE', reasons)
      : result('NOT LAUNCHED', ['PREPARATION_REJECTED'], null, true)
    if (!reasons.length && record.unsupported === true && evidence('unsupported-route')) {
      return result('UNSUPPORTED', ['ROUTE_UNSUPPORTED_WITH_EVIDENCE'])
    }
    return result('INCONCLUSIVE', ['PRECONDITION_OR_OBSERVATION_UNAVAILABLE', ...reasons])
  }
  if (!launched) return result('INCONCLUSIVE', reasons)
  if (reasons.length || !candidate) return result('INCONCLUSIVE', reasons, candidate)
  return result(candidate, [], candidate, true)
}

module.exports = { classify, REQUIRED }
