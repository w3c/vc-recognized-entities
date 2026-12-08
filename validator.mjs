/**
 * Checks a credential against the GS1 licence that recognizes its issuer.
 * A verifier runs this function once for each link of the recognition chain,
 * so it only compares `credential` with `options.chain[0]`.
 *
 * @param {object} credential - The credential being validated.
 * @param {object} options - The validation options.
 * @param {Array<object>} options.chain - The rest of the recognition
 *   chain; `chain[0]` recognizes the issuer of `credential`.
 * @param {string} options.action - The action being evaluated.
 * @param {string} options.evaluationDateTime - The evaluation time.
 *
 * @returns {{valid: boolean, errors: Array<object>,
 *   warnings: Array<object>}} The validation result.
 */
export default function validate(credential, options) {
  // throw on any option this validator does not recognize
  const knownOptions = new Set(['chain', 'action', 'evaluationDateTime']);
  for(const name of Object.keys(options)) {
    if(!knownOptions.has(name)) {
      const error = new Error(`Unrecognized option "${name}".`);
      error.type =
        'https://www.w3.org/TR/vc-data-model#UNRECOGNIZED_OPTION_ERROR';
      throw error;
    }
  }
  const errors = [];
  const fail = (code, title, detail) => errors.push(
    {type: `https://id.gs1.org/validators#${code}`, title, detail});

  // the licence that recognizes the issuer, and the entity it licenses
  const licence = Array.isArray(options.chain) ? options.chain[0] : undefined;
  const issuerId = getId(credential.issuer);
  const entity = asArray(licence?.credentialSubject)
    .find(subject => subject?.id === issuerId);
  if(!entity) {
    fail('MISSING_RECOGNIZER', 'Recognizer not found',
      `No recognized entity ${issuerId} in chain[0].`);
    return {valid: false, errors, warnings: []};
  }

  // the licence type determines which credential types its licensee may
  // issue; only licences may recognize entities themselves
  const allowed = HIERARCHY[gs1Type(licence)];
  const childType = gs1Type(credential);
  const check = allowed?.[childType];
  if(!check || (!HIERARCHY[childType] &&
     asArray(credential.type).includes('RecognizedEntityCredential'))) {
    fail('CREDENTIAL_TYPE_NOT_ALLOWED', 'Credential type not allowed',
      `A ${childType} may not be issued under a ${gs1Type(licence)}, ` +
      'and only licences may recognize entities.');
  } else {
    for(const subject of asArray(credential.credentialSubject)) {
      check(entity, subject ?? {}, fail);
    }
  }

  // a licensee that recognizes others passes these checks on to them
  const required = asArray(entity.recognizedTo)
    .flatMap(action => asArray(action?.credentialValidator))
    .filter(validator => validator?.mediaType === 'text/javascript');
  const actions = asArray(credential.credentialSubject)
    .flatMap(subject => asArray(subject?.recognizedTo));
  for(const action of actions) {
    const declared = asArray(action?.credentialValidator);
    for(const {id, digestMultibase} of required) {
      if(!declared.some(validator => validator?.id === id &&
          validator.digestMultibase === digestMultibase)) {
        fail('VALIDATOR_NOT_PROPAGATED', 'Credential validator missing',
          `A recognized action does not declare the validator ${id}.`);
      }
    }
  }

  return {valid: errors.length === 0, errors, warnings: []};
}

// licence type -> credential types that its licensee may issue, each with
// the rule that relates the issued credential to the licence
const HIERARCHY = {
  GS1PrefixLicenseCredential: {
    GS1CompanyPrefixLicenseCredential: checkPrefixWithinLicence
  },
  GS1CompanyPrefixLicenseCredential: {
    KeyCredential: checkGtinWithinLicence,
    ProductDataCredential: checkGtinWithinLicence
  }
};
const GS1_TYPES = new Set(Object.keys(HIERARCHY).concat(
  ...Object.values(HIERARCHY).map(Object.keys)));

// a GS1 Company Prefix extends the GS1 Prefix licensed above it
function checkPrefixWithinLicence(entity, subject, fail) {
  const {licenseValue: prefix} = entity;
  const {licenseValue: companyPrefix} = subject;
  if(!isDigits(prefix) || !isDigits(companyPrefix) ||
     companyPrefix.length <= prefix.length ||
     !companyPrefix.startsWith(prefix)) {
    fail('PREFIX_MISMATCH', 'Licence outside licence',
      `Licence ${companyPrefix} does not extend licence ${prefix}.`);
  }
}

// a GTIN in a GS1 Digital Link URI has a valid check digit and, after its
// indicator digit, begins with the GS1 Company Prefix licensed above it
function checkGtinWithinLicence(entity, subject, fail) {
  const gtin = /^https:\/\/[^/?#]+\/01\/(\d{14})(?:[/?#]|$)/
    .exec(String(subject.id))?.[1];
  if(!gtin || !hasValidCheckDigit(gtin)) {
    fail('INVALID_GTIN', 'Invalid GTIN',
      `${subject.id} does not identify a GTIN with a valid check digit.`);
  } else if(!isDigits(entity.licenseValue) ||
     !gtin.slice(1).startsWith(entity.licenseValue)) {
    fail('PREFIX_MISMATCH', 'GTIN outside licence',
      `GTIN ${gtin} is not within licence ${entity.licenseValue}.`);
  }
}

// GS1 mod-10 check digit over a numeric string that ends in it
function hasValidCheckDigit(digits) {
  let sum = 0;
  for(let i = digits.length - 2, weight = 3; i >= 0; --i) {
    sum += Number(digits[i]) * weight;
    weight = 4 - weight;
  }
  return (10 - sum % 10) % 10 === Number(digits[digits.length - 1]);
}

// the one GS1 hierarchy type of a credential, if it has exactly one
function gs1Type(credential) {
  const types = asArray(credential?.type).filter(type => GS1_TYPES.has(type));
  return types.length === 1 ? types[0] : undefined;
}

function isDigits(value) {
  return typeof value === 'string' && /^\d+$/.test(value);
}

function getId(value) {
  return typeof value === 'string' ? value : value?.id;
}

function asArray(value) {
  return value === undefined ? [] : [].concat(value);
}
