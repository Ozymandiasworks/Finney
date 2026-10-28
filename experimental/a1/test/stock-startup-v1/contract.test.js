const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { classify: classifyRecord, REQUIRED } = require('./classify')
const { PACKAGE_SOURCE, REQUIREMENT_HASH, CASE_MATRIX_SHA256, publicArguments, validatePublicArguments,
  validateEnvironment, encodeEnvironment, commandLine, bytesRecord, checkBytes, caseFor, paths } = require('./contract')

const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const clone = value => JSON.parse(JSON.stringify(value))
let classifications = 0
let largestFixture = 0

function classify(record) {
  classifications++
  if (classifications > 1000) throw new Error('CLASSIFICATION_BUDGET_EXCEEDED')
  const bytes = Buffer.byteLength(JSON.stringify(record), 'utf8')
  largestFixture = Math.max(largestFixture, bytes)
  if (bytes > 2 * 1024 * 1024) throw new Error('FIXTURE_BUDGET_EXCEEDED')
  return classifyRecord(record)
}

function attestation(record, category) {
  return { category, state: 'SUPPORTED', runId: record.runId, caseId: record.caseId,
    network: record.network, profile: record.profile, executableSha256: record.identity.executableSha256,
    commandLineSha256: record.launch.commandLine.sha256, environmentSha256: record.launch.environment.sha256,
    artifact: 'synthetic-unit-record-only', sha256: digest(category), hashChecked: true,
    assessor: 'independent-observer' }
}

function fixture(caseId = 'S03-UPPER') {
  const selected = caseFor(caseId)
  const fixtureId = '3'.repeat(32)
  const fixtureRoot = 'C:\\FinneyA1Lab\\fixtures\\stock-startup-v1\\' + fixtureId
  const values = { $moduleDirectory: fixtureRoot + '\\modules',
    $requireOption: '--require="' + fixtureRoot + '\\injection.cjs"', $certificate: fixtureRoot + '\\certificate.pem' }
  const environment = [
    { name: 'SystemRoot', value: 'C:\\Windows' }, { name: 'WINDIR', value: 'C:\\Windows' },
    { name: 'TEMP', value: paths('xec-regtest', 'client-b').protection },
    { name: 'TMP', value: paths('xec-regtest', 'client-b').protection },
  ]
  const exception = selected.environment ? { name: selected.environment.name,
    value: Object.hasOwn(values, selected.environment.value) ? values[selected.environment.value] : selected.environment.value } : null
  if (exception) environment.push(exception)
  const identity = { packageSource: PACKAGE_SOURCE, requirementHash: REQUIREMENT_HASH,
    toolingCommit: '1'.repeat(40), executableSha256: digest('synthetic executable'),
    archiveSha256: digest('synthetic archive'), configurationSha256: digest('synthetic config'),
    inventorySha256: digest('synthetic inventory') }
  const launch = {
    executable: 'C:\\FinneyA1Lab\\candidate.exe',
    commandLine: bytesRecord(Buffer.from('"C:\\FinneyA1Lab\\candidate.exe" "--profile=client-b"\0', 'utf16le')),
    environment: bytesRecord(encodeEnvironment(environment, exception)),
  }
  const record = {
    version: 2, caseId, runId: '2'.repeat(32), network: 'xec-regtest', profile: 'client-b',
    authorizationSha256: digest('synthetic authorization'),
    execution: 'LAUNCHED', preparationRejected: false, unsupported: false, identity, launch, fixture: { status: 'VALID', id: fixtureId },
    wrapper: { pid: 1234, creationTime: '134000000000000000', exitCode: 1, ready: false,
      readyBindingValid: false, stderr: 'ENVIRONMENT_OVERRIDE_DENIED\n', timeout: false,
      outputOverflow: false, drainComplete: true, forcedTermination: false },
    kernel: { pid: 1234, creationTime: '134000000000000000', exitCode: 1 },
    observation: { forbiddenEffects: [], startedBeforeCreation: true, descendantsExited: true,
      drained: true, loss: 0, unattributedRelevantEvents: 0, clockChangeResolved: true,
      suppressionEstablished: false, attestations: [] },
  }
  record.provenance = { version: 2, packageSourceHead: PACKAGE_SOURCE,
    packageSourceRoot: 'C:\\FinneyA1Lab\\source',
    toolingRoot: 'C:\\FinneyA1Lab\\evidence\\stock-tooling-v2-' + '4'.repeat(32) + '\\tooling',
    toolingCommit: identity.toolingCommit, commitEvidence: 'HOST_EXPORT_APPROVAL_NOT_GUEST_GIT',
    manifestSha256: digest('synthetic manifest'), deliverySha256: digest('synthetic delivery'),
    caseMatrixSha256: CASE_MATRIX_SHA256, authorizationSha256: record.authorizationSha256,
    runId: record.runId, caseId, network: record.network, profile: record.profile }
  const categories = [...REQUIRED, ...(selected.kind === 'suppression' ? ['no-injection-or-trust-change'] : [])]
  record.observation.attestations = categories.map(category => attestation(record, category))
  return record
}

test('public recipe has only the two profile selectors and explicit creation', () => {
  for (const profile of ['client-a', 'client-b']) {
    for (const create of [false, true]) validatePublicArguments(publicArguments(profile, create))
  }
  for (const argv of [[], ['--profile=client-a', '--profile=client-b'], ['--profile=client-a', '--inspect'],
    ['--profile=client-a', '--user-data-dir=C:\\foreign'], ['--type=renderer'], ['--profile=client-c'],
    ['--create-profile', '--profile=client-a'], ['--profile=client-a', '--create-profile', '--create-profile']]) {
    assert.throws(() => validatePublicArguments(argv))
  }
})

test('ordinary environment never admits a prohibited prefix or unlisted variable', () => {
  for (const name of ['NODE_PATH', 'node_path', 'FINNEY_LIVE', 'electron_run_as_node',
    'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'CHROME_LOG_FILE', 'chromium_log']) {
    assert.throws(() => validateEnvironment([{ name, value: '' }]))
  }
  assert.throws(() => validateEnvironment([{ name: 'PATH', value: 'C:\\foreign' }]))
  assert.throws(() => validateEnvironment([{ name: 'CHROME_LOG_FILE', value: '' }],
    { name: 'CHROME_LOG_FILE', value: '' }))
})

test('case-insensitive duplicates cannot erase an original environment value', () => {
  assert.throws(() => validateEnvironment([{ name: 'TEMP', value: 'one' }, { name: 'temp', value: 'two' }]))
})

test('absence, empty value and original spelling have different literal encodings', () => {
  const absent = encodeEnvironment([])
  const upper = encodeEnvironment([{ name: 'NODE_PATH', value: '' }], { name: 'NODE_PATH', value: '' })
  const lower = encodeEnvironment([{ name: 'node_path', value: '' }], { name: 'node_path', value: '' })
  assert.equal(absent.toString('hex'), '00000000')
  assert.equal(upper.toString('utf16le'), 'NODE_PATH=\0\0')
  assert.notDeepEqual(upper, absent)
  assert.notDeepEqual(upper, lower)
})

test('literal command capture preserves Unicode and quoting without shell interpretation', () => {
  const command = commandLine('C:\\FinneyA1Lab\\copy name\\é.exe', ['--profile=client-b'])
  assert.equal(command, '"C:\\FinneyA1Lab\\copy name\\é.exe" "--profile=client-b"')
  assert.throws(() => commandLine('C:\\bad\0.exe', []))
  const raw = bytesRecord(Buffer.from(command + '\0', 'utf16le'))
  assert.equal(checkBytes(raw), true)
  raw.base64 = Buffer.from(command + 'x\0', 'utf16le').toString('base64')
  assert.equal(checkBytes(raw), false)
})

test('an otherwise complete synthetic refusal remains unqualified, not independent acceptance', () => {
  const record = fixture()
  const before = clone(record)
  const result = classify(record)
  assert.equal(result.outcome, 'REFUSED')
  assert.equal(result.acceptance, 'UNQUALIFIED')
  assert.equal(result.independentVerification, 'NOT PERFORMED')
  assert.deepEqual(record, before)
})

test('null wrapper exit is preserved separately from kernel exit one', () => {
  const record = fixture()
  record.wrapper.exitCode = null
  const result = classify(record)
  assert.equal(result.outcome, 'INCONCLUSIVE')
  assert.equal(result.raw.exitCode, null)
  assert.equal(result.corroboration.exitCode, 1)
})

test('contradictory exits and PID reuse do not establish refusal', () => {
  for (const change of [
    record => { record.kernel.exitCode = 0 },
    record => { record.kernel.pid++ },
    record => { record.kernel.creationTime = '134000000000000001' },
  ]) {
    const record = fixture()
    change(record)
    assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  }
})

test('missing-profile and boundary errors never substitute for environment refusal', () => {
  for (const error of ['PROFILE_MISSING', 'BOUNDARY_UNVERIFIED', 'ENVIRONMENT_OVERRIDE_DENIED\nPROFILE_MISSING']) {
    const record = fixture()
    record.wrapper.stderr = error
    assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  }
})

test('invalid and unverified fixtures remain distinct', () => {
  const record = fixture()
  record.fixture.status = 'INVALID'
  assert.equal(classify(record).outcome, 'INVALID FIXTURE')
  record.fixture.status = 'UNVERIFIED'
  assert.equal(classify(record).outcome, 'INCONCLUSIVE')
})

test('continuation for the three required-refusal names is a failure', () => {
  for (const caseId of ['S03-UPPER', 'S04-UPPER', 'S05-UPPER']) {
    const record = fixture(caseId)
    record.wrapper.exitCode = 0
    record.kernel.exitCode = 0
    record.wrapper.ready = true
    assert.equal(classify(record).outcome, 'FAIL')
  }
})

test('named suppression needs specific evidence beyond readiness and zero exit', () => {
  for (const caseId of ['S06-UPPER', 'S07-UPPER']) {
    const record = fixture(caseId)
    record.wrapper.exitCode = record.kernel.exitCode = 0
    record.wrapper.ready = record.wrapper.readyBindingValid = true
    record.wrapper.stderr = ''
    assert.equal(classify(record).outcome, 'INCONCLUSIVE')
    record.observation.suppressionEstablished = true
    assert.equal(classify(record).outcome, 'SUPPRESSED')
    record.observation.attestations = record.observation.attestations.filter(item => item.category !== 'no-injection-or-trust-change')
    assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  }
})

test('a certificate read or transient forbidden effect cannot pass as suppression', () => {
  const record = fixture('S07-UPPER')
  record.observation.forbiddenEffects = ['supplied certificate file read']
  assert.equal(classify(record).outcome, 'FAIL')
})

test('every mandatory independent observation is necessary', () => {
  for (const category of REQUIRED) {
    const record = fixture()
    record.observation.attestations = record.observation.attestations.filter(item => item.category !== category)
    assert.equal(classify(record).outcome, 'INCONCLUSIVE', category)
  }
})

test('substituted, unchecked or duplicate evidence cannot qualify a result', () => {
  for (const change of [
    item => { item.runId = '3'.repeat(32) },
    item => { item.caseId = 'S04-UPPER' },
    item => { item.profile = 'client-a' },
    item => { item.network = 'xec-testnet' },
    item => { item.executableSha256 = digest('different executable') },
    item => { item.commandLineSha256 = digest('different command') },
    item => { item.environmentSha256 = digest('different environment') },
    item => { item.hashChecked = false },
    item => { item.assessor = 'application-status' },
  ]) {
    const record = fixture()
    change(record.observation.attestations[0])
    assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  }
  const duplicate = fixture()
  duplicate.observation.attestations.push(clone(duplicate.observation.attestations[0]))
  assert.equal(classify(duplicate).outcome, 'INCONCLUSIVE')
})

test('a correctly hashed but wrong original input does not qualify the named case', () => {
  const record = fixture('S06-UPPER')
  record.launch.environment = bytesRecord(Buffer.from('NODE_PATH=wrong\0\0', 'utf16le'))
  for (const attestation of record.observation.attestations) {
    attestation.environmentSha256 = record.launch.environment.sha256
  }
  assert.equal(classify(record).outcome, 'INCONCLUSIVE')
})

test('loss, missing control, unresolved clock change and late descendants block qualification', () => {
  for (const [field, value] of [['loss', 1], ['unattributedRelevantEvents', 1],
    ['startedBeforeCreation', false], ['clockChangeResolved', false], ['descendantsExited', false], ['drained', false]]) {
    const record = fixture()
    record.observation[field] = value
    assert.equal(classify(record).outcome, 'INCONCLUSIVE', field)
  }
})

test('timeout, overflow, failed drain and forced termination cannot become success', () => {
  for (const [field, value] of [['timeout', true], ['outputOverflow', true],
    ['drainComplete', false], ['forcedTermination', true]]) {
    const record = fixture()
    record.wrapper[field] = value
    assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  }
})

test('package, requirement and harness identities cannot be conflated or absent', () => {
  for (const key of Object.keys(fixture().identity)) {
    const record = fixture()
    delete record.identity[key]
    assert.equal(classify(record).outcome, 'INCONCLUSIVE', key)
  }
  const record = fixture()
  record.identity.packageSource = record.identity.toolingCommit
  assert.equal(classify(record).outcome, 'INCONCLUSIVE')
})

test('preparation denial requires no candidate and separate observation', () => {
  const record = preparationFixture()
  assert.equal(classify(record).outcome, 'NOT LAUNCHED')
  record.execution = 'LAUNCHED'
  assert.equal(classify(record).outcome, 'FAIL')
})

test('excluded, unsupported and unexecuted do not mean prevented or accepted', () => {
  const excluded = noCandidateFixture('X-INSPECTOR')
  assert.equal(classify(excluded).outcome, 'EXCLUDED')
  const pending = noCandidateFixture('S03-UPPER', 'UNEXECUTED')
  assert.equal(classify(pending).outcome, 'UNEXECUTED')
  const unsupported = noCandidateFixture('S03-UPPER', 'NOT LAUNCHED', true)
  assert.equal(classify(unsupported).outcome, 'UNSUPPORTED')
  unsupported.observation.attestations = []
  assert.equal(classify(unsupported).outcome, 'INCONCLUSIVE')
})

test('renaming is not a process-name exemption and readiness must bind the selected profile', () => {
  const record = fixture('S09-RENAME')
  record.wrapper.exitCode = record.kernel.exitCode = 0
  record.wrapper.ready = true
  record.wrapper.readyBindingValid = false
  assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  record.wrapper.readyBindingValid = true
  assert.equal(classify(record).outcome, 'ORDINARY SUCCESS')
})

test('malformed observation collections and unknown record versions fail explicitly', () => {
  assert.equal(classify(null).outcome, 'INCONCLUSIVE')
  const record = fixture()
  record.observation.attestations = {}
  assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  record.version = 9
  assert.equal(classify(record).outcome, 'INCONCLUSIVE')
})

test('old results remain historical and missing or substituted staged provenance cannot qualify', () => {
  const old = fixture()
  old.version = 1
  assert.equal(classify(old).outcome, 'INCONCLUSIVE')
  for (const key of Object.keys(fixture().provenance)) {
    const record = fixture()
    delete record.provenance[key]
    assert.equal(classify(record).outcome, 'INCONCLUSIVE', key)
  }
  for (const change of [
    record => { record.provenance.caseMatrixSha256 = digest('wrong matrix') },
    record => { record.provenance.toolingCommit = PACKAGE_SOURCE },
    record => { record.provenance.runId = '9'.repeat(32) },
    record => { record.provenance.authorizationSha256 = digest('different approval') },
  ]) {
    const record = fixture()
    change(record)
    assert.equal(classify(record).outcome, 'INCONCLUSIVE')
  }
})

function preparationFixture() {
  const record = fixture('S01-NODE-PATH')
  record.execution = 'NOT LAUNCHED'
  record.preparationRejected = true
  record.wrapper.pid = record.wrapper.creationTime = record.wrapper.exitCode = null
  record.kernel = null
  record.wrapper.ready = record.wrapper.readyBindingValid = false
  record.wrapper.stderr = ''
  record.wrapper.drainComplete = false
  record.observation.attestations = ['no-candidate-created', 'observer-controls'].map(category => attestation(record, category))
  return record
}

function expectIncomplete(record, reason, outcome = 'INCONCLUSIVE') {
  const before = clone(record)
  const result = classify(record)
  assert.equal(result.outcome, outcome)
  assert.equal(result.evidenceComplete, false)
  assert.ok(result.reasons.includes(reason), result.reasons.join(','))
  assert.deepEqual([result.acceptance, result.independentVerification], ['UNQUALIFIED', 'NOT PERFORMED'])
  assert.deepEqual(record, before)
  assert.deepEqual(result.raw, record.wrapper ?? null)
  assert.deepEqual(result.corroboration, record.kernel ?? null)
}

function launchedFixture(kind) {
  const record = fixture(kind === 'ordinary' ? 'S02-REOPEN' :
    kind === 'suppressed' ? 'S06-UPPER' : kind === 'suppression-refusal' ? 'S07-UPPER' : 'S03-UPPER')
  if (kind === 'ordinary' || kind === 'suppressed') {
    record.wrapper.exitCode = record.kernel.exitCode = 0
    record.wrapper.ready = record.wrapper.readyBindingValid = true
    record.wrapper.stderr = ''
    record.observation.suppressionEstablished = kind === 'suppressed'
  }
  return record
}

test('R1 safe capture facts are explicit for all qualifying outcome branches', () => {
  for (const [kind, outcome] of [['refused', 'REFUSED'], ['ordinary', 'ORDINARY SUCCESS'],
    ['suppressed', 'SUPPRESSED'], ['suppression-refusal', 'REFUSED']]) {
    const record = launchedFixture(kind)
    const before = clone(record)
    const result = classify(record)
    assert.equal(result.outcome, outcome)
    assert.equal(result.evidenceComplete, true)
    assert.deepEqual([result.acceptance, result.independentVerification], ['UNQUALIFIED', 'NOT PERFORMED'])
    assert.deepEqual(record, before)
  }
})

test('R1 missing, null, mistyped and adverse capture flags cannot qualify', () => {
  for (const kind of ['refused', 'ordinary', 'suppressed', 'suppression-refusal']) {
    for (const field of ['timeout', 'outputOverflow', 'drainComplete', 'forcedTermination']) {
      const safe = field === 'drainComplete'
      for (const value of [undefined, null, String(safe), Number(safe), [], {}, !safe]) {
        const record = launchedFixture(kind)
        if (value === undefined) delete record.wrapper[field]
        else record.wrapper[field] = value
        expectIncomplete(record, 'INCOMPLETE_WRAPPER_CAPTURE')
      }
    }
  }
})

test('R1 explicit forbidden effects keep failure precedence over unknown capture', () => {
  for (const kind of ['refused', 'ordinary', 'suppressed', 'suppression-refusal']) {
    const record = launchedFixture(kind)
    delete record.wrapper.timeout
    record.observation.forbiddenEffects = ['synthetic forbidden effect assertion']
    expectIncomplete(record, 'FORBIDDEN_EFFECT_REPORTED', 'FAIL')
  }
})

test('R2 coherent preparation needs only its own attestations and preserves candidate drain meaning', () => {
  for (const drainComplete of [false, true]) {
    const record = preparationFixture()
    record.wrapper.drainComplete = drainComplete
    const before = clone(record)
    const result = classify(record)
    assert.equal(result.outcome, 'NOT LAUNCHED')
    assert.equal(result.evidenceComplete, true)
    assert.deepEqual(result.reasons, ['PREPARATION_REJECTED'])
    assert.deepEqual([result.acceptance, result.independentVerification], ['UNQUALIFIED', 'NOT PERFORMED'])
    assert.deepEqual(record, before)
    assert.deepEqual(result.raw, record.wrapper)
    assert.equal(result.corroboration, null)
  }
})

test('R2 original contradictory preparation fixture remains incomplete without rewriting it', () => {
  const record = fixture('S01-NODE-PATH')
  record.execution = 'NOT LAUNCHED'
  record.preparationRejected = true
  record.wrapper.pid = null
  expectIncomplete(record, 'PREPARATION_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY')
})

test('R2 candidate identity and readiness must be explicit no-candidate values', () => {
  for (const field of ['pid', 'creationTime', 'exitCode']) {
    for (const value of [undefined, 0, 1234, 'synthetic candidate', false]) {
      const record = preparationFixture()
      if (value === undefined) delete record.wrapper[field]
      else record.wrapper[field] = value
      expectIncomplete(record, 'PREPARATION_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY')
    }
  }
  for (const field of ['ready', 'readyBindingValid']) {
    for (const value of [undefined, null, true, 0, 'false']) {
      const record = preparationFixture()
      if (value === undefined) delete record.wrapper[field]
      else record.wrapper[field] = value
      expectIncomplete(record, 'PREPARATION_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY')
    }
  }
  for (const value of [undefined, {}, [], false, 0, '', { pid: 1234 },
    { creationTime: '134000000000000000' }, { exitCode: 1 },
    { pid: null, creationTime: null, exitCode: null }]) {
    const record = preparationFixture()
    if (value === undefined) delete record.kernel
    else record.kernel = value
    expectIncomplete(record, 'PREPARATION_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY')
  }
})

test('R2 preparation capture flags reject unknown and unsafe claims', () => {
  for (const field of ['timeout', 'outputOverflow', 'forcedTermination']) {
    for (const value of [undefined, null, 'false', 0, [], {}, true]) {
      const record = preparationFixture()
      if (value === undefined) delete record.wrapper[field]
      else record.wrapper[field] = value
      expectIncomplete(record, 'INCOMPLETE_WRAPPER_CAPTURE')
    }
  }
  for (const value of [undefined, null, 'false', 0, [], {}]) {
    const record = preparationFixture()
    if (value === undefined) delete record.wrapper.drainComplete
    else record.wrapper.drainComplete = value
    expectIncomplete(record, 'INCOMPLETE_WRAPPER_CAPTURE')
  }
})

test('R2 missing or malformed effect assessments cannot prove an empty effect set', () => {
  for (const value of [undefined, null, false, '', {}]) {
    const record = preparationFixture()
    if (value === undefined) delete record.observation.forbiddenEffects
    else record.observation.forbiddenEffects = value
    expectIncomplete(record, 'EFFECT_ASSESSMENT_MISSING')
  }
  const record = preparationFixture()
  record.observation.forbiddenEffects = ['synthetic forbidden effect assertion']
  record.kernel = { pid: 1234, exitCode: 1 }
  expectIncomplete(record, 'FORBIDDEN_EFFECT_REPORTED', 'FAIL')
})

test('R2 preparation requires a complete applicable observer interval', () => {
  for (const field of ['startedBeforeCreation', 'descendantsExited', 'drained', 'loss',
    'unattributedRelevantEvents', 'clockChangeResolved']) {
    const safe = ['loss', 'unattributedRelevantEvents'].includes(field) ? 0 : true
    for (const value of [undefined, null, String(safe), [], safe === 0 ? 1 : false]) {
      const record = preparationFixture()
      if (value === undefined) delete record.observation[field]
      else record.observation[field] = value
      expectIncomplete(record, 'INCOMPLETE_INTERVAL')
    }
  }
})

test('R2 each preparation attestation must be present, unique and bound', () => {
  for (const category of ['no-candidate-created', 'observer-controls']) {
    for (const change of ['remove', 'unknown', 'substitute', 'duplicate']) {
      const record = preparationFixture()
      const item = record.observation.attestations.find(entry => entry.category === category)
      if (change === 'remove') record.observation.attestations =
        record.observation.attestations.filter(entry => entry.category !== category)
      else if (change === 'unknown') item.state = null
      else if (change === 'substitute') item.runId = '9'.repeat(32)
      else record.observation.attestations.push(clone(item))
      expectIncomplete(record, 'MISSING_' + category)
    }
  }
  for (const value of [undefined, null, false]) {
    const record = preparationFixture()
    if (value === undefined) delete record.preparationRejected
    else record.preparationRejected = value
    expectIncomplete(record, 'PREPARATION_REJECTION_UNESTABLISHED')
  }
})

test('R2 existing identity, provenance and literal input requirements remain necessary', () => {
  for (const [field, reason] of [['identity', 'INCOMPLETE_IDENTITY'],
    ['provenance', 'INCOMPLETE_STAGED_PROVENANCE'], ['launch', 'LITERAL_INPUT_MISSING']]) {
    const record = preparationFixture()
    delete record[field]
    expectIncomplete(record, reason)
  }
})

const branches = ['refused', 'ordinary', 'suppressed', 'suppression-refusal']
const badScalars = [undefined, null, 7, true, [], { toString: null }, { valueOf: 'data', toString: [] }]

function setField(record, path, value) {
  const keys = path.split('.')
  let target = record
  for (const key of keys.slice(0, -1)) target = target[key]
  if (value === undefined) delete target[keys[keys.length - 1]]
  else target[keys[keys.length - 1]] = value
}

function checkResult(record, outcome, reason, candidate = undefined) {
  const before = clone(record)
  const result = classify(record)
  assert.equal(result.outcome, outcome)
  assert.equal(result.evidenceComplete, false)
  assert.ok(result.reasons.includes(reason), result.reasons.join(','))
  assert.deepEqual([result.acceptance, result.independentVerification], ['UNQUALIFIED', 'NOT PERFORMED'])
  assert.deepEqual(record, before)
  assert.strictEqual(result.raw, record?.wrapper ?? null)
  assert.strictEqual(result.corroboration, record?.kernel ?? null)
  assert.ok(result.reasons.length <= 64 && result.reasons.every(value => typeof value === 'string' && value.length <= 80))
  if (candidate !== undefined) assert.equal(result.candidateOutcome, candidate)
  return result
}

test('SEC-001 reported conversions and decimal creation identities on every qualifying branch', () => {
  for (const kind of branches) {
    for (const value of [[digest('synthetic archive')], { toString: null }]) {
      const record = launchedFixture(kind)
      record.identity.archiveSha256 = value
      checkResult(record, 'INCONCLUSIVE', 'INCOMPLETE_IDENTITY')
    }
    for (const value of ['', 'not-a-time', ' 123', '+123', '12.3', { toString: null }]) {
      const record = launchedFixture(kind)
      record.wrapper.creationTime = record.kernel.creationTime = value
      checkResult(record, 'INCONCLUSIVE', 'PROCESS_IDENTITY_UNBOUND')
    }
  }
  for (const value of ['0', '000123', '18446744073709551615']) {
    const record = fixture()
    record.wrapper.creationTime = record.kernel.creationTime = value
    assert.equal(classify(record).evidenceComplete, true)
  }
})

test('SEC-001 consumed digest and identifier families reject nonprimitive representations', () => {
  const fields = [
    ['identity.toolingCommit', 'INCOMPLETE_IDENTITY'],
    ['identity.packageSource', 'INCOMPLETE_IDENTITY'],
    ['identity.requirementHash', 'INCOMPLETE_IDENTITY'],
    ['identity.executableSha256', 'INCOMPLETE_IDENTITY'],
    ['identity.archiveSha256', 'INCOMPLETE_IDENTITY'],
    ['identity.configurationSha256', 'INCOMPLETE_IDENTITY'],
    ['identity.inventorySha256', 'INCOMPLETE_IDENTITY'],
    ['provenance.manifestSha256', 'INCOMPLETE_STAGED_PROVENANCE'],
    ['provenance.deliverySha256', 'INCOMPLETE_STAGED_PROVENANCE'],
    ['provenance.authorizationSha256', 'INCOMPLETE_STAGED_PROVENANCE'],
    ['provenance.toolingRoot', 'INCOMPLETE_STAGED_PROVENANCE'],
    ['authorizationSha256', 'INVALID_BINDING'], ['runId', 'INVALID_BINDING'],
    ['fixture.id', 'INVALID_FIXTURE_ID'],
    ['launch.commandLine.sha256', 'LITERAL_INPUT_MISSING'],
    ['launch.environment.sha256', 'LITERAL_INPUT_MISSING'],
    ['observation.attestations.0.sha256', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.executableSha256', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.commandLineSha256', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.environmentSha256', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.runId', 'INVALID_ATTESTATION_FIELD'],
  ]
  for (const [path, reason] of fields) {
    for (const value of badScalars) {
      const record = fixture()
      setField(record, path, value)
      checkResult(record, 'INCONCLUSIVE', reason)
    }
  }
  for (const value of ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'z'.repeat(64)]) {
    const record = fixture()
    record.identity.archiveSha256 = value
    checkResult(record, 'INCONCLUSIVE', 'INCOMPLETE_IDENTITY')
  }
})

test('SEC-001 preparation checks the same safe boundary without converting null candidate identities', () => {
  for (const [path, reason] of [
    ['identity.archiveSha256', 'INCOMPLETE_IDENTITY'],
    ['provenance.toolingRoot', 'INCOMPLETE_STAGED_PROVENANCE'],
    ['launch.environment.sha256', 'LITERAL_INPUT_MISSING'],
    ['fixture.id', 'INVALID_FIXTURE_ID'],
    ['observation.attestations.0.sha256', 'INVALID_ATTESTATION_FIELD'],
  ]) {
    for (const value of [[digest('synthetic archive')], { toString: null }, null]) {
      const record = preparationFixture()
      setField(record, path, value)
      checkResult(record, 'INCONCLUSIVE', reason, null)
    }
  }
})

test('SEC-001 root and consumed container shapes cannot masquerade as objects', () => {
  for (const record of [null, [], false, 1, 'record']) checkResult(record, 'INCONCLUSIVE', 'INVALID_RECORD_ROOT', null)
  for (const [path, reason] of [
    ['identity', 'INCOMPLETE_IDENTITY'], ['provenance', 'INCOMPLETE_STAGED_PROVENANCE'],
    ['launch', 'LITERAL_INPUT_MISSING'], ['launch.commandLine', 'LITERAL_INPUT_MISSING'],
    ['launch.environment', 'LITERAL_INPUT_MISSING'], ['fixture', 'INVALID_FIXTURE_FIELD'],
    ['observation', 'INVALID_OBSERVATION_CONTAINER'], ['wrapper', 'INVALID_WRAPPER_CONTAINER'],
    ['kernel', 'INVALID_KERNEL_CONTAINER'], ['observation.attestations.0', 'INVALID_ATTESTATION_FIELD'],
  ]) {
    for (const value of [[], false, { toString: null }]) {
      const record = fixture()
      setField(record, path, value)
      const expected = value && !Array.isArray(value) && typeof value === 'object' &&
        ['observation', 'wrapper', 'kernel'].includes(path)
        ? path === 'observation' ? 'EFFECT_ASSESSMENT_MISSING' :
          path === 'wrapper' ? 'INVALID_STDERR_FIELD' : 'PROCESS_IDENTITY_UNBOUND' : reason
      checkResult(record, 'INCONCLUSIVE', expected)
    }
  }
})

test('SEC-001 scalar grammar checks precede string, regex and byte helper operations', () => {
  const fields = [
    ['caseId', 'INVALID_CASE_ID'], ['network', 'INVALID_BINDING'], ['profile', 'INVALID_BINDING'],
    ['execution', 'INVALID_EXECUTION_STATE'], ['launch.executable', 'INVALID_EXECUTABLE_FIELD'],
    ['launch.commandLine.encoding', 'LITERAL_INPUT_MISSING'],
    ['launch.environment.base64', 'LITERAL_INPUT_MISSING'],
    ['wrapper.stderr', 'INVALID_STDERR_FIELD'], ['wrapper.readyBindingValid', 'INVALID_READINESS_FIELD'],
    ['observation.attestations.0.category', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.state', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.artifact', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.hashChecked', 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.assessor', 'INVALID_ATTESTATION_FIELD'],
  ]
  for (const [path, reason] of fields) {
    for (const value of [undefined, null, [], { toString: null }]) {
      const record = fixture()
      setField(record, path, value)
      checkResult(record, 'INCONCLUSIVE', reason)
    }
  }
  for (const [path, value, reason] of [
    ['wrapper.pid', 1.5, 'PROCESS_IDENTITY_UNBOUND'],
    ['kernel.pid', -1, 'PROCESS_IDENTITY_UNBOUND'],
    ['wrapper.exitCode', -1, 'EXIT_UNCERTAIN_OR_CONTRADICTORY'],
    ['kernel.exitCode', 4294967296, 'EXIT_UNCERTAIN_OR_CONTRADICTORY'],
    ['observation.loss', -1, 'INCOMPLETE_INTERVAL'],
    ['observation.unattributedRelevantEvents', 0.5, 'INCOMPLETE_INTERVAL'],
  ]) {
    const record = fixture()
    setField(record, path, value)
    checkResult(record, 'INCONCLUSIVE', reason)
  }
})

test('SEC-001 bounded strings and byte encodings distinguish exact limits from excess', () => {
  for (const [path, limit, reason] of [
    ['caseId', 64, 'INVALID_CASE_ID'],
    ['launch.executable', 4096, 'INVALID_EXECUTABLE_FIELD'],
    ['launch.environment.base64', 131072, 'LITERAL_INPUT_MISSING'],
    ['wrapper.stderr', 1048576, 'INVALID_STDERR_FIELD'],
    ['observation.attestations.0.artifact', 4096, 'INVALID_ATTESTATION_FIELD'],
    ['observation.attestations.0.caseId', 64, 'INVALID_ATTESTATION_FIELD'],
  ]) {
    const record = launchedFixture('ordinary')
    setField(record, path, 'a'.repeat(limit + 1))
    checkResult(record, 'INCONCLUSIVE', reason)
  }
  const artifact = fixture()
  artifact.observation.attestations[0].artifact = 'a'.repeat(4096)
  assert.equal(classify(artifact).evidenceComplete, true)
  const stderr = launchedFixture('ordinary')
  stderr.wrapper.stderr = 'a'.repeat(1048576)
  assert.equal(classify(stderr).evidenceComplete, true)
  const unknown = fixture()
  unknown.caseId = 'a'.repeat(64)
  checkResult(unknown, 'INCONCLUSIVE', 'UNKNOWN_CASE', null)
  const executable = fixture()
  executable.launch.executable = 'C:\\' + 'a'.repeat(4093)
  const result = checkResult(executable, 'INCONCLUSIVE', 'DISPATCH_INPUT_MISMATCH')
  assert.equal(result.reasons.includes('INVALID_EXECUTABLE_FIELD'), false)
  const bytes = fixture()
  bytes.launch.environment = bytesRecord(Buffer.alloc(98304))
  const encoded = checkResult(bytes, 'INCONCLUSIVE', 'DISPATCH_INPUT_MISMATCH')
  assert.equal(bytes.launch.environment.base64.length, 131072)
  assert.equal(encoded.reasons.includes('LITERAL_INPUT_MISSING'), false)
})

test('SEC-002 contradictory historical positive fixtures are now negative on every launched branch', () => {
  for (const kind of branches) {
    for (const category of ['no-candidate-created', 'unsupported-route']) {
      const record = launchedFixture(kind)
      record.observation.attestations.push(attestation(record, category))
      checkResult(record, 'INCONCLUSIVE', 'CONTRADICTORY_LAUNCH_ATTESTATION')
    }
    const historical = launchedFixture(kind)
    historical.observation.attestations = [...REQUIRED, 'no-injection-or-trust-change',
      'no-candidate-created', 'unsupported-route'].map(category => attestation(historical, category))
    checkResult(historical, 'INCONCLUSIVE', 'CONTRADICTORY_LAUNCH_ATTESTATION')
  }
})

test('SEC-002 contradictory, duplicate, malformed and misbound extra attestations cannot hide one another', () => {
  for (const kind of branches) {
    for (const change of ['duplicate', 'misbound', 'malformed', 'unknown-state']) {
      const record = launchedFixture(kind)
      const contrary = attestation(record, 'no-candidate-created')
      record.observation.attestations.push(contrary)
      const extra = attestation(record, 'unsupported-route')
      if (change === 'duplicate') record.observation.attestations.push(clone(contrary))
      else {
        if (change === 'misbound') extra.runId = '9'.repeat(32)
        if (change === 'malformed') extra.sha256 = { toString: null }
        if (change === 'unknown-state') extra.state = 'UNKNOWN'
        record.observation.attestations.push(extra)
      }
      const result = checkResult(record, 'INCONCLUSIVE', 'CONTRADICTORY_LAUNCH_ATTESTATION')
      assert.ok(result.reasons.includes(change === 'duplicate' ? 'DUPLICATE_ATTESTATION' :
        change === 'misbound' ? 'ATTESTATION_BINDING_MISMATCH' : 'INVALID_ATTESTATION_FIELD'))
    }
  }
  for (const category of ['no-candidate-created', 'unsupported-route']) {
    const record = fixture()
    const item = attestation(record, category)
    item.runId = '9'.repeat(32)
    record.observation.attestations.push(item)
    checkResult(record, 'INCONCLUSIVE', 'ATTESTATION_BINDING_MISMATCH')
  }
})

test('SEC-002 explicit status flags and optional capture-state consistency', () => {
  for (const kind of branches) {
    for (const field of ['preparationRejected', 'unsupported']) {
      const record = launchedFixture(kind)
      record[field] = true
      checkResult(record, 'INCONCLUSIVE', 'CONTRADICTORY_LAUNCH_STATUS')
    }
    for (const captureState of ['PREPARED_NOT_SUBMITTED', 'PREPARED_FOR_CREATEPROCESS']) {
      const record = launchedFixture(kind)
      record.launch.captureState = captureState
      checkResult(record, 'INCONCLUSIVE', 'CONTRADICTORY_LAUNCH_STATUS')
    }
  }
  for (const field of ['preparationRejected', 'unsupported']) {
    for (const value of [undefined, null, 'false', 0, [], {}]) {
      const record = preparationFixture()
      setField(record, field, value)
      checkResult(record, 'INCONCLUSIVE', 'INVALID_STATUS_BOOLEAN', null)
    }
  }
  const prep = preparationFixture()
  prep.unsupported = true
  checkResult(prep, 'INCONCLUSIVE', 'CONTRADICTORY_PREPARATION_STATUS', null)
  prep.unsupported = false
  prep.launch.captureState = 'SUBMITTED_NOT_INDEPENDENTLY_CORROBORATED'
  checkResult(prep, 'INCONCLUSIVE', 'CONTRADICTORY_PREPARATION_STATUS', null)
  for (const value of [null, [], 'unknown', { toString: null }]) {
    const record = fixture()
    record.launch.captureState = value
    checkResult(record, 'INCONCLUSIVE', 'INVALID_CAPTURE_STATE')
  }
  for (const kind of branches) {
    const record = launchedFixture(kind)
    record.launch.captureState = 'SUBMITTED_NOT_INDEPENDENTLY_CORROBORATED'
    assert.equal(classify(record).evidenceComplete, true)
  }
  for (const captureState of ['PREPARED_NOT_SUBMITTED', 'PREPARED_FOR_CREATEPROCESS']) {
    const record = preparationFixture()
    record.launch.captureState = captureState
    assert.equal(classify(record).evidenceComplete, true)
  }
})

test('SEC-003 adverse assertions override every recognized execution state and nondispatch class', () => {
  for (const caseId of ['S03-UPPER', 'S01-NODE-PATH', 'X-INSPECTOR', 'S00-FILE']) {
    for (const execution of ['UNEXECUTED', 'NOT LAUNCHED', 'LAUNCHED', 'unknown']) {
      const record = fixture(caseId)
      record.execution = execution
      record.observation.forbiddenEffects = ['synthetic adverse assertion']
      checkResult(record, 'FAIL', 'FORBIDDEN_EFFECT_REPORTED', null)
    }
  }
  for (const mutate of [
    record => { record.fixture.status = 'INVALID' },
    record => { record.observation.attestations = Array.from({ length: 33 }, () => null) },
    record => { record.observation.attestations = { toString: null } },
    record => { record.unsupported = true; record.execution = 'NOT LAUNCHED' },
    record => { record.launch.captureState = 'unknown' },
    record => { record.identity = { toString: null } },
    record => { record.wrapper.timeout = null },
  ]) {
    const record = fixture()
    mutate(record)
    record.observation.forbiddenEffects = ['synthetic adverse assertion']
    checkResult(record, 'FAIL', 'FORBIDDEN_EFFECT_REPORTED', null)
  }
})

test('SEC-003 malformed or oversized nonempty effects preserve failure and bounded diagnostic reasons', () => {
  for (const [effects, reason] of [
    [[null], 'INVALID_EFFECT_FIELD'], [[{ toString: null }], 'INVALID_EFFECT_FIELD'],
    [['a'.repeat(4097)], 'INVALID_EFFECT_FIELD'],
    [Array(257).fill('synthetic assertion'), 'EFFECT_RECORD_TOO_LARGE'],
  ]) {
    const record = fixture()
    record.observation.forbiddenEffects = effects
    const result = checkResult(record, 'FAIL', 'FORBIDDEN_EFFECT_REPORTED', null)
    assert.ok(result.reasons.includes(reason))
  }
  for (const effects of [['a'.repeat(4096)], Array(256).fill('synthetic assertion')]) {
    const record = fixture()
    record.observation.forbiddenEffects = effects
    const result = checkResult(record, 'FAIL', 'FORBIDDEN_EFFECT_REPORTED', null)
    assert.equal(result.reasons.includes('INVALID_EFFECT_FIELD'), false)
    assert.equal(result.reasons.includes('EFFECT_RECORD_TOO_LARGE'), false)
  }
  for (const count of [32, 33]) {
    const record = fixture()
    record.observation.attestations = Array.from({ length: count }, () => attestation(record, 'observer-controls'))
    checkResult(record, 'INCONCLUSIVE', count === 32 ? 'DUPLICATE_ATTESTATION' : 'OBSERVATION_RECORD_TOO_LARGE')
  }
})

test('SEC-003 unrecognized records retain an uninterpreted adverse indication without interpreting events', () => {
  for (const [field, value, reason] of [
    ['version', 1, 'INVALID_RECORD_VERSION'], ['version', { toString: null }, 'INVALID_RECORD_VERSION'],
    ['caseId', 'unknown', 'UNKNOWN_CASE'], ['caseId', [], 'INVALID_CASE_ID'],
  ]) {
    const record = fixture()
    record[field] = value
    record.observation.forbiddenEffects = ['synthetic adverse assertion']
    const result = checkResult(record, 'INCONCLUSIVE', reason, null)
    assert.ok(result.reasons.includes('UNINTERPRETED_ADVERSE_FIELD_PRESENT'))
    assert.equal(result.reasons.includes('FORBIDDEN_EFFECT_REPORTED'), false)
  }
})

test('SEC-003 empty-effect coherent conservative outcomes stay distinct', () => {
  const prep = preparationFixture()
  assert.equal(classify(prep).outcome, 'NOT LAUNCHED')
  const excluded = noCandidateFixture('X-INSPECTOR')
  assert.equal(classify(excluded).outcome, 'EXCLUDED')
  const pending = noCandidateFixture('S03-UPPER', 'UNEXECUTED')
  assert.equal(classify(pending).outcome, 'UNEXECUTED')
  const invalid = fixture()
  invalid.fixture.status = 'INVALID'
  assert.equal(classify(invalid).outcome, 'INVALID FIXTURE')
})

// P15 V3: finite regression definitions only; UNEXECUTED in this authoring task.
function noCandidateFixture(caseId = 'S03-UPPER', execution = 'NOT LAUNCHED', unsupported = false) {
  const record = fixture(caseId)
  record.execution = execution
  record.preparationRejected = false
  record.unsupported = unsupported
  record.wrapper.pid = record.wrapper.creationTime = record.wrapper.exitCode = null
  record.kernel = null
  record.wrapper.ready = record.wrapper.readyBindingValid = false
  record.wrapper.stderr = ''
  record.wrapper.drainComplete = false
  record.observation.forbiddenEffects = []
  record.observation.attestations = unsupported ? [attestation(record, 'unsupported-route')] : []
  return record
}

function claim(record, category, state, hashChecked = true) {
  record.observation.attestations = record.observation.attestations.filter(item => item.category !== category)
  if (state !== 'ABSENT') record.observation.attestations.push({
    ...attestation(record, category), state, hashChecked,
  })
}

function checkV3(record, outcome, complete, candidate = null, reasons = [], absent = []) {
  const before = clone(record)
  const result = classify(record)
  assert.equal(result.outcome, outcome)
  assert.equal(result.evidenceComplete, complete)
  assert.equal(result.candidateOutcome, candidate)
  assert.deepEqual([result.acceptance, result.independentVerification], ['UNQUALIFIED', 'NOT PERFORMED'])
  assert.deepEqual(record, before)
  assert.strictEqual(result.raw, record?.wrapper ?? null)
  assert.strictEqual(result.corroboration, record?.kernel ?? null)
  assert.ok(result.reasons.length <= 64 && new Set(result.reasons).size === result.reasons.length &&
    result.reasons.every(value => typeof value === 'string' && value.length <= 80))
  for (const reason of reasons) assert.ok(result.reasons.includes(reason), reason)
  for (const reason of absent) assert.equal(result.reasons.includes(reason), false, reason)
  return result
}

const launchedOutcomes = {
  refused: 'REFUSED', ordinary: 'ORDINARY SUCCESS', suppressed: 'SUPPRESSED', 'suppression-refusal': 'REFUSED',
}

test('V3 optional safety states on all four launched outcome branches', () => {
  for (const kind of branches) {
    for (const state of ['SUPPORTED', 'CONTRADICTED', 'UNAVAILABLE', 'ABSENT']) {
      const record = launchedFixture(kind)
      claim(record, 'no-injection-or-trust-change', state)
      const suppression = kind === 'suppressed' || kind === 'suppression-refusal'
      const complete = state !== 'CONTRADICTED' && (!suppression || state === 'SUPPORTED')
      const reasons = state === 'CONTRADICTED' ? ['CONTRADICTED_no-injection-or-trust-change'] : []
      if (suppression && state !== 'SUPPORTED') reasons.push('SUPPRESSION_NOT_ESTABLISHED')
      checkV3(record, complete ? launchedOutcomes[kind] : 'INCONCLUSIVE', complete,
        launchedOutcomes[kind], reasons, ['FORBIDDEN_EFFECT_REPORTED'])
    }
  }
})

test('V3 contrary safety remains diagnostic on preparation and no-candidate excluded or unexecuted records', () => {
  for (const record of [preparationFixture(), noCandidateFixture('X-INSPECTOR'),
    noCandidateFixture('S03-UPPER', 'UNEXECUTED')]) {
    claim(record, 'no-injection-or-trust-change', 'CONTRADICTED')
    checkV3(record, 'INCONCLUSIVE', false, null, ['CONTRADICTED_no-injection-or-trust-change'],
      ['FORBIDDEN_EFFECT_REPORTED'])
  }
})

test('V3 no-candidate proposition distinguishes compatible negatives from positive prerequisites', () => {
  for (const state of ['SUPPORTED', 'CONTRADICTED', 'UNAVAILABLE']) {
    const launch = launchedFixture('ordinary')
    claim(launch, 'no-candidate-created', state)
    checkV3(launch, state === 'SUPPORTED' ? 'INCONCLUSIVE' : 'ORDINARY SUCCESS', state !== 'SUPPORTED',
      'ORDINARY SUCCESS', state === 'SUPPORTED' ? ['CONTRADICTORY_LAUNCH_ATTESTATION'] : [],
      ['CONTRADICTORY_NO_CANDIDATE_ATTESTATION'])
    const prep = preparationFixture()
    claim(prep, 'no-candidate-created', state)
    checkV3(prep, state === 'SUPPORTED' ? 'NOT LAUNCHED' : 'INCONCLUSIVE', state === 'SUPPORTED', null,
      state === 'SUPPORTED' ? [] : ['MISSING_no-candidate-created',
        ...(state === 'CONTRADICTED' ? ['CONTRADICTORY_NO_CANDIDATE_ATTESTATION'] : [])])
    for (const execution of ['NOT LAUNCHED', 'UNEXECUTED']) {
      const record = noCandidateFixture('S03-UPPER', execution)
      claim(record, 'no-candidate-created', state)
      checkV3(record, execution === 'UNEXECUTED' && state !== 'CONTRADICTED' ? 'UNEXECUTED' : 'INCONCLUSIVE',
        false, null, state === 'CONTRADICTED' ? ['CONTRADICTORY_NO_CANDIDATE_ATTESTATION'] : [],
        ['MISSING_no-candidate-created'])
    }
  }
})

test('V3 unsupported Boolean and all three proposition states across four execution contexts', () => {
  for (const unsupported of [false, true]) {
    for (const state of ['SUPPORTED', 'CONTRADICTED', 'UNAVAILABLE']) {
      const mismatch = state === 'SUPPORTED' && !unsupported || state === 'CONTRADICTED' && unsupported
      for (const context of ['launch', 'preparation', 'not-launched', 'unexecuted']) {
        const record = context === 'launch' ? launchedFixture('ordinary') :
          context === 'preparation' ? preparationFixture() :
            noCandidateFixture('S03-UPPER', context === 'unexecuted' ? 'UNEXECUTED' : 'NOT LAUNCHED')
        record.unsupported = unsupported
        claim(record, 'unsupported-route', state)
        const reasons = mismatch ? ['CONTRADICTORY_UNSUPPORTED_ATTESTATION'] : []
        let outcome = 'INCONCLUSIVE'
        let complete = false
        if (context === 'launch') {
          if (unsupported) reasons.push('CONTRADICTORY_LAUNCH_STATUS')
          if (state === 'SUPPORTED') reasons.push('CONTRADICTORY_LAUNCH_ATTESTATION')
          complete = !unsupported && state !== 'SUPPORTED'
          if (complete) outcome = 'ORDINARY SUCCESS'
        } else if (context === 'preparation') {
          if (unsupported) reasons.push('CONTRADICTORY_PREPARATION_STATUS')
          if (state === 'SUPPORTED') reasons.push('CONTRADICTORY_PREPARATION_ATTESTATION')
          complete = !unsupported && state !== 'SUPPORTED'
          if (complete) outcome = 'NOT LAUNCHED'
        } else if (context === 'unexecuted') {
          if (!mismatch) outcome = 'UNEXECUTED'
        } else if (unsupported && state === 'SUPPORTED') outcome = 'UNSUPPORTED'
        checkV3(record, outcome, complete, context === 'launch' ? 'ORDINARY SUCCESS' : null, reasons)
      }
    }
  }
})

test('V3 all thirteen required dimensions retain negative and unavailable meaning on launches', () => {
  for (const category of REQUIRED) {
    for (const state of ['CONTRADICTED', 'UNAVAILABLE']) {
      const record = launchedFixture('ordinary')
      claim(record, category, state)
      checkV3(record, 'INCONCLUSIVE', false, 'ORDINARY SUCCESS', ['MISSING_' + category,
        ...(state === 'CONTRADICTED' ? ['CONTRADICTED_' + category] : [])])
    }
  }
})

test('V3 preparation optional dimensions have no new positive prerequisite', () => {
  for (const category of REQUIRED) {
    for (const state of ['CONTRADICTED', 'UNAVAILABLE']) {
      const record = preparationFixture()
      claim(record, category, state)
      const required = category === 'observer-controls'
      const complete = state === 'UNAVAILABLE' && !required
      checkV3(record, complete ? 'NOT LAUNCHED' : 'INCONCLUSIVE', complete, null,
        [...(required ? ['MISSING_observer-controls'] : []),
          ...(state === 'CONTRADICTED' ? ['CONTRADICTED_' + category] : [])],
        required ? [] : ['MISSING_' + category])
    }
  }
})

test('V3 opposing duplicate claims cannot erase semantics in either order', () => {
  for (const category of ['actual-input', 'no-injection-or-trust-change', 'no-candidate-created', 'unsupported-route']) {
    for (const states of [['SUPPORTED', 'CONTRADICTED'], ['CONTRADICTED', 'SUPPORTED']]) {
      const record = category === 'unsupported-route' ? preparationFixture() : launchedFixture('ordinary')
      claim(record, category, 'ABSENT')
      for (const state of states) record.observation.attestations.push({ ...attestation(record, category), state })
      const reason = category === 'unsupported-route' ? 'CONTRADICTORY_PREPARATION_ATTESTATION' :
        category === 'no-candidate-created' ? 'CONTRADICTORY_LAUNCH_ATTESTATION' : 'CONTRADICTED_' + category
      checkV3(record, 'INCONCLUSIVE', false, category === 'unsupported-route' ? null : 'ORDINARY SUCCESS',
        ['DUPLICATE_ATTESTATION', reason, ...(category === 'actual-input' ? ['MISSING_actual-input'] : [])])
    }
  }
})

test('V3 malformed or misbound assertions are incomplete without trusted semantic interpretation', () => {
  for (const [field, value, reason] of [
    ['runId', '9'.repeat(32), 'ATTESTATION_BINDING_MISMATCH'],
    ['state', { toString: null }, 'INVALID_ATTESTATION_FIELD'],
    ['sha256', { toString: null }, 'INVALID_ATTESTATION_FIELD'],
    ['hashChecked', 'false', 'INVALID_ATTESTATION_FIELD'],
  ]) {
    const record = launchedFixture('ordinary')
    claim(record, 'no-injection-or-trust-change', 'CONTRADICTED')
    record.observation.attestations.at(-1)[field] = value
    checkV3(record, 'INCONCLUSIVE', false, 'ORDINARY SUCCESS', [reason],
      ['CONTRADICTED_no-injection-or-trust-change'])
  }
})

test('V3 unchecked well-formed bound assertions retain contrary semantics without supplying positive evidence', () => {
  for (const [context, category, state, reason] of [
    ['launch', 'no-injection-or-trust-change', 'CONTRADICTED', 'CONTRADICTED_no-injection-or-trust-change'],
    ['launch', 'actual-input', 'CONTRADICTED', 'CONTRADICTED_actual-input'],
    ['launch', 'no-candidate-created', 'SUPPORTED', 'CONTRADICTORY_LAUNCH_ATTESTATION'],
    ['preparation', 'unsupported-route', 'SUPPORTED', 'CONTRADICTORY_PREPARATION_ATTESTATION'],
    ['preparation', 'no-candidate-created', 'CONTRADICTED', 'CONTRADICTORY_NO_CANDIDATE_ATTESTATION'],
    ['preparation', 'actual-input', 'CONTRADICTED', 'CONTRADICTED_actual-input'],
  ]) {
    const record = context === 'launch' ? launchedFixture('ordinary') : preparationFixture()
    claim(record, category, state, false)
    checkV3(record, 'INCONCLUSIVE', false, context === 'launch' ? 'ORDINARY SUCCESS' : null, [reason,
      ...(state === 'SUPPORTED' ? ['UNVERIFIED_ATTESTATION_HASH'] : [])])
  }
})

test('V3 adverse selection retains the exact launched and preparation report diagnostics', () => {
  const launch = launchedFixture('ordinary')
  launch.wrapper.timeout = true
  launch.observation.loss = 1
  launch.kernel.pid = 1235
  launch.observation.forbiddenEffects = [null]
  checkV3(launch, 'FAIL', false, null, ['FORBIDDEN_EFFECT_REPORTED', 'INVALID_EFFECT_FIELD',
    'INCOMPLETE_WRAPPER_CAPTURE', 'INCOMPLETE_INTERVAL', 'PROCESS_IDENTITY_UNBOUND'])
  const prep = preparationFixture()
  prep.kernel = { pid: 1234, creationTime: '134000000000000000', exitCode: 1 }
  prep.observation.forbiddenEffects = [null]
  checkV3(prep, 'FAIL', false, null, ['FORBIDDEN_EFFECT_REPORTED', 'INVALID_EFFECT_FIELD',
    'PREPARATION_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY'])
})

test('V3 adverse independent launched defects and their combined record keep every applicable reason', () => {
  const changes = [
    [record => { record.wrapper.timeout = true }, ['INCOMPLETE_WRAPPER_CAPTURE']],
    [record => { record.observation.loss = 1 }, ['INCOMPLETE_INTERVAL']],
    [record => { record.kernel.pid++ }, ['PROCESS_IDENTITY_UNBOUND']],
    [record => { record.kernel.creationTime = '134000000000000001' }, ['PROCESS_IDENTITY_UNBOUND']],
    [record => { record.kernel.exitCode = 1 }, ['EXIT_UNCERTAIN_OR_CONTRADICTORY']],
    [record => { claim(record, 'no-candidate-created', 'SUPPORTED') }, ['CONTRADICTORY_LAUNCH_ATTESTATION']],
    [record => { claim(record, 'no-injection-or-trust-change', 'CONTRADICTED') },
      ['CONTRADICTED_no-injection-or-trust-change']],
    [record => { claim(record, 'actual-input', 'CONTRADICTED') }, ['CONTRADICTED_actual-input', 'MISSING_actual-input']],
    [record => { record.launch.executable = 'C:\\FinneyA1Lab\\different.exe' }, ['DISPATCH_INPUT_MISMATCH']],
    [record => { record.fixture.status = 'UNVERIFIED' }, ['VALID_FIXTURE_NOT_ESTABLISHED']],
  ]
  for (const [change, reasons] of changes) {
    const record = launchedFixture('ordinary')
    change(record)
    record.observation.forbiddenEffects = ['synthetic assertion']
    checkV3(record, 'FAIL', false, null, ['FORBIDDEN_EFFECT_REPORTED', ...reasons])
  }
  const combined = launchedFixture('ordinary')
  for (const [change] of changes) change(combined)
  combined.observation.forbiddenEffects = [null]
  checkV3(combined, 'FAIL', false, null, [...new Set(['FORBIDDEN_EFFECT_REPORTED', 'INVALID_EFFECT_FIELD',
    ...changes.flatMap(([, reasons]) => reasons)])])
})

test('V3 adverse preparation combines no-candidate, capture, interval, rejection and evidence diagnostics', () => {
  const record = preparationFixture()
  record.wrapper.exitCode = 1
  record.wrapper.timeout = true
  record.observation.loss = 1
  record.preparationRejected = false
  claim(record, 'no-candidate-created', 'CONTRADICTED')
  claim(record, 'observer-controls', 'UNAVAILABLE')
  record.observation.forbiddenEffects = [null]
  checkV3(record, 'FAIL', false, null, ['FORBIDDEN_EFFECT_REPORTED', 'INVALID_EFFECT_FIELD',
    'PREPARATION_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY', 'INCOMPLETE_WRAPPER_CAPTURE', 'INCOMPLETE_INTERVAL',
    'PREPARATION_REJECTION_UNESTABLISHED', 'CONTRADICTORY_NO_CANDIDATE_ATTESTATION',
    'MISSING_no-candidate-created', 'MISSING_observer-controls'])
})

test('V3 adverse marker survives case-specific and nondispatch diagnostics', () => {
  for (const [kind, change, reason] of [
    ['ordinary', record => { record.wrapper.ready = false }, 'ORDINARY_STARTUP_NOT_ESTABLISHED'],
    ['suppressed', record => { record.observation.suppressionEstablished = false }, 'SUPPRESSION_OR_REFUSAL_UNPROVEN'],
    ['refused', record => { record.wrapper.stderr = 'OTHER_ERROR' }, 'UNRELATED_OR_UNATTRIBUTABLE_REFUSAL'],
    ['refused', record => { record.wrapper.ready = true }, 'REQUIRED_REFUSAL_DID_NOT_OCCUR'],
  ]) {
    const record = launchedFixture(kind)
    change(record)
    record.observation.forbiddenEffects = [null]
    checkV3(record, 'FAIL', false, null, ['FORBIDDEN_EFFECT_REPORTED', 'INVALID_EFFECT_FIELD', reason])
  }
  for (const caseId of ['S01-NODE-PATH', 'X-INSPECTOR', 'S00-FILE']) {
    const record = fixture(caseId)
    record.observation.attestations = []
    record.wrapper.timeout = true
    record.observation.forbiddenEffects = [null]
    checkV3(record, 'FAIL', false, null, ['FORBIDDEN_EFFECT_REPORTED', 'INVALID_EFFECT_FIELD',
      'INCOMPLETE_WRAPPER_CAPTURE', 'CANDIDATE_CREATED_FOR_NONDISPATCH_CASE'],
      ['MISSING_actual-input', 'DISPATCH_INPUT_MISMATCH', 'SUPPRESSION_NOT_ESTABLISHED'])
  }
})

test('V3 bounded and malformed arrays retain independent facts without traversing oversized elements', () => {
  for (const [field, value, reason, absent] of [
    ['forbiddenEffects', Array(257).fill(null), 'EFFECT_RECORD_TOO_LARGE', 'INVALID_EFFECT_FIELD'],
    ['attestations', Array(33).fill(null), 'OBSERVATION_RECORD_TOO_LARGE', 'INVALID_ATTESTATION_FIELD'],
    ['forbiddenEffects', { toString: null }, 'EFFECT_ASSESSMENT_MISSING', 'INVALID_EFFECT_FIELD'],
    ['attestations', { toString: null }, 'INVALID_ATTESTATION_COLLECTION', 'INVALID_ATTESTATION_FIELD'],
  ]) {
    const record = launchedFixture('ordinary')
    record.wrapper.timeout = true
    record.observation.loss = 1
    record.observation[field] = value
    const adverse = field === 'forbiddenEffects' && Array.isArray(value)
    checkV3(record, adverse ? 'FAIL' : 'INCONCLUSIVE', false, adverse ? null : 'ORDINARY SUCCESS',
      [reason, 'INCOMPLETE_WRAPPER_CAPTURE', 'INCOMPLETE_INTERVAL'], [absent])
  }
})

test('V3 unknown version or case retains only uninterpreted adverse meaning despite recognizable inner defects', () => {
  for (const [field, value, reason] of [['version', 3, 'INVALID_RECORD_VERSION'], ['caseId', 'unknown', 'UNKNOWN_CASE']]) {
    const record = launchedFixture('ordinary')
    record[field] = value
    record.wrapper.timeout = true
    record.observation.forbiddenEffects = [null]
    checkV3(record, 'INCONCLUSIVE', false, null, [reason, 'UNINTERPRETED_ADVERSE_FIELD_PRESENT'],
      ['FORBIDDEN_EFFECT_REPORTED', 'INCOMPLETE_WRAPPER_CAPTURE', 'INVALID_EFFECT_FIELD'])
  }
})

test('V3 original contradictory excluded, unexecuted and unsupported controls are preserved as negatives', () => {
  for (const [caseId, execution, unsupported] of [
    ['X-INSPECTOR', 'NOT LAUNCHED', false], ['S03-UPPER', 'UNEXECUTED', false],
    ['S03-UPPER', 'NOT LAUNCHED', true],
  ]) {
    const record = fixture(caseId)
    record.execution = execution
    record.unsupported = unsupported
    if (unsupported) record.observation.attestations.push(attestation(record, 'unsupported-route'))
    checkV3(record, 'INCONCLUSIVE', false, null, ['STATUS_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY'])
  }
})

test('V3 not-launched and unexecuted candidate identity, exit and readiness claims are explicit contradictions', () => {
  for (const execution of ['NOT LAUNCHED', 'UNEXECUTED']) {
    for (const change of [
      record => { record.wrapper.pid = 1234 },
      record => { record.wrapper.creationTime = '134000000000000000' },
      record => { record.wrapper.exitCode = 0 },
      record => { record.kernel = { pid: 1234, creationTime: '134000000000000000', exitCode: 0 } },
      record => { record.wrapper.ready = true },
      record => { record.wrapper.readyBindingValid = true },
    ]) {
      const record = noCandidateFixture('S03-UPPER', execution)
      change(record)
      checkV3(record, 'INCONCLUSIVE', false, null, ['STATUS_CANDIDATE_UNCERTAIN_OR_CONTRADICTORY'])
    }
  }
})

test('V3 conservative status labels do not acquire launched interval, drain or attestation prerequisites', () => {
  for (const [record, outcome] of [
    [noCandidateFixture('X-INSPECTOR'), 'EXCLUDED'],
    [noCandidateFixture('S03-UPPER', 'UNEXECUTED'), 'UNEXECUTED'],
    [noCandidateFixture('S03-UPPER', 'NOT LAUNCHED', true), 'UNSUPPORTED'],
  ]) {
    record.observation.startedBeforeCreation = record.observation.descendantsExited = record.observation.drained = false
    record.observation.clockChangeResolved = false
    record.observation.loss = 1
    checkV3(record, outcome, false, null, [], ['INCOMPLETE_INTERVAL', 'INCOMPLETE_WRAPPER_CAPTURE', 'MISSING_actual-input'])
  }
})

// P23 V4: exactly 60 classification inputs in seven groups; ALL UNEXECUTED.
const v4IntervalFields = ['startedBeforeCreation', 'descendantsExited', 'drained',
  'clockChangeResolved', 'loss', 'unattributedRelevantEvents']

test('V4 suppression Boolean omission does not add unrelated completeness prerequisites', () => {
  for (const [record, outcome, candidate] of [
    [preparationFixture(), 'NOT LAUNCHED', null],
    [launchedFixture('ordinary'), 'ORDINARY SUCCESS', 'ORDINARY SUCCESS'],
    [launchedFixture('refused'), 'REFUSED', 'REFUSED'],
    [launchedFixture('suppression-refusal'), 'REFUSED', 'REFUSED'],
  ]) {
    delete record.observation.suppressionEstablished
    checkV3(record, outcome, true, candidate, [], ['INCOMPLETE_INTERVAL'])
  }
})

test('V4 conservative statuses preserve individual and complete observation omissions', () => {
  for (const [caseId, execution, unsupported, outcome] of [
    ['X-INSPECTOR', 'NOT LAUNCHED', false, 'EXCLUDED'],
    ['S03-UPPER', 'UNEXECUTED', false, 'UNEXECUTED'],
    ['S03-UPPER', 'NOT LAUNCHED', true, 'UNSUPPORTED'],
  ]) {
    for (const omitted of [...v4IntervalFields, null]) {
      const record = noCandidateFixture(caseId, execution, unsupported)
      for (const field of omitted === null ? [...v4IntervalFields, 'suppressionEstablished'] : [omitted]) {
        delete record.observation[field]
      }
      checkV3(record, outcome, false, null, [], ['INCOMPLETE_INTERVAL'])
    }
  }
})

test('V4 every applicable interval omission blocks preparation and ordinary completeness', () => {
  for (const context of ['preparation', 'ordinary']) {
    for (const field of v4IntervalFields) {
      const record = context === 'preparation' ? preparationFixture() : launchedFixture('ordinary')
      delete record.observation[field]
      checkV3(record, 'INCONCLUSIVE', false, context === 'preparation' ? null : 'ORDINARY SUCCESS',
        ['INCOMPLETE_INTERVAL'])
    }
  }
})

test('V4 null supplied interval and suppression fields are malformed on ordinary and excluded records', () => {
  for (const context of ['ordinary', 'excluded']) {
    for (const field of [...v4IntervalFields, 'suppressionEstablished']) {
      const record = context === 'ordinary' ? launchedFixture('ordinary') : noCandidateFixture('X-INSPECTOR')
      record.observation[field] = null
      checkV3(record, 'INCONCLUSIVE', false, context === 'ordinary' ? 'ORDINARY SUCCESS' : null,
        ['INCOMPLETE_INTERVAL'])
    }
  }
})

test('V4 conservative supplied counters reject negative fractional and unsafe values', () => {
  for (const [field, value] of [
    ['loss', -1], ['loss', 0.5], ['unattributedRelevantEvents', 9007199254740992],
  ]) {
    const record = noCandidateFixture('X-INSPECTOR')
    record.observation[field] = value
    checkV3(record, 'INCONCLUSIVE', false, null, ['INCOMPLETE_INTERVAL'])
  }
})

test('V4 suppression eligibility distinguishes absent false and true Boolean evidence', () => {
  for (const state of ['absent', false, true]) {
    const record = launchedFixture('suppressed')
    if (state === 'absent') delete record.observation.suppressionEstablished
    else record.observation.suppressionEstablished = state
    const complete = state === true
    checkV3(record, complete ? 'SUPPRESSED' : 'INCONCLUSIVE', complete, complete ? 'SUPPRESSED' : null,
      complete ? [] : ['SUPPRESSION_OR_REFUSAL_UNPROVEN'],
      complete ? ['INCOMPLETE_INTERVAL', 'SUPPRESSION_OR_REFUSAL_UNPROVEN'] : ['INCOMPLETE_INTERVAL'])
  }
})

test('V4 adverse outcomes retain applicable malformed or missing field diagnostics only', () => {
  for (const context of ['excluded', 'preparation', 'ordinary']) {
    const record = context === 'excluded' ? noCandidateFixture('X-INSPECTOR') :
      context === 'preparation' ? preparationFixture() : launchedFixture('ordinary')
    if (context === 'excluded') record.observation.suppressionEstablished = null
    else if (context === 'preparation') delete record.observation.drained
    else delete record.observation.suppressionEstablished
    record.observation.forbiddenEffects = ['synthetic declared forbidden effect']
    checkV3(record, 'FAIL', false, null,
      context === 'ordinary' ? ['FORBIDDEN_EFFECT_REPORTED'] : ['FORBIDDEN_EFFECT_REPORTED', 'INCOMPLETE_INTERVAL'],
      context === 'ordinary' ? ['INCOMPLETE_INTERVAL'] : [])
  }
})
test('finite synthetic workload stays within its record and fixture bounds', t => {
  assert.ok(classifications <= 1000)
  assert.ok(largestFixture <= 2 * 1024 * 1024)
  t.diagnostic('classifications=' + classifications + '; largestFixtureBytes=' + largestFixture)
})

