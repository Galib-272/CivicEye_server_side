import { ORGANIZATION_ROLE_PERMISSIONS, OrganizationPermission } from '../access/permissions';
import {
  demoOfficialDomains,
  isAllowedOfficialDomain,
  officialDomainSchema,
} from './organizations.schemas';
import { isOnOfficialDomain } from './organizations.service';

describe('official government domain', () => {
  it.each(['dncc.gov.bd', 'DSCC.GOV.BD', '@ccc.gov.bd', ' rhd.gov.bd '])('accepts %p', (value) => {
    expect(officialDomainSchema.safeParse(value).success).toBe(true);
  });

  it('normalizes case, whitespace and a leading @', () => {
    expect(officialDomainSchema.parse(' @DNCC.Gov.BD ')).toBe('dncc.gov.bd');
  });

  it.each([
    'gmail.com',
    'dncc.gov.bd.attacker.com',
    'gov.bd.example.org',
    'not a domain',
    '.gov.bd',
  ])('rejects %p', (value) => {
    expect(officialDomainSchema.safeParse(value).success).toBe(false);
  });
});

describe('demo organization domains', () => {
  it('parses a comma-separated list and drops invalid entries', () => {
    expect(demoOfficialDomains(' DIU.edu.bd, @example.org , not a domain,')).toEqual([
      'diu.edu.bd',
      'example.org',
    ]);
    expect(demoOfficialDomains(undefined)).toEqual([]);
  });

  it('allows a listed demo domain and its subdomains only', () => {
    expect(isAllowedOfficialDomain('diu.edu.bd', ['diu.edu.bd'])).toBe(true);
    expect(isAllowedOfficialDomain('cse.diu.edu.bd', ['diu.edu.bd'])).toBe(true);
    expect(isAllowedOfficialDomain('evildiu.edu.bd', ['diu.edu.bd'])).toBe(false);
    expect(isAllowedOfficialDomain('diu.edu.bd', [])).toBe(false);
    expect(isAllowedOfficialDomain('dncc.gov.bd', [])).toBe(true);
  });

  it('applies ORG_DEMO_DOMAINS to the schema at validation time', () => {
    const before = process.env.ORG_DEMO_DOMAINS;
    try {
      delete process.env.ORG_DEMO_DOMAINS;
      expect(officialDomainSchema.safeParse('diu.edu.bd').success).toBe(false);
      process.env.ORG_DEMO_DOMAINS = 'diu.edu.bd';
      expect(officialDomainSchema.parse('DIU.edu.bd')).toBe('diu.edu.bd');
      expect(officialDomainSchema.safeParse('gmail.com').success).toBe(false);
    } finally {
      if (before === undefined) delete process.env.ORG_DEMO_DOMAINS;
      else process.env.ORG_DEMO_DOMAINS = before;
    }
  });
});

describe('isOnOfficialDomain', () => {
  it('accepts the domain and its subdomains', () => {
    expect(isOnOfficialDomain('mayor@dncc.gov.bd', 'dncc.gov.bd')).toBe(true);
    expect(isOnOfficialDomain('it@mail.dncc.gov.bd', 'dncc.gov.bd')).toBe(true);
    expect(isOnOfficialDomain('MAYOR@DNCC.GOV.BD', 'dncc.gov.bd')).toBe(true);
  });

  it('rejects lookalike and unrelated domains', () => {
    expect(isOnOfficialDomain('x@evildncc.gov.bd', 'dncc.gov.bd')).toBe(false);
    expect(isOnOfficialDomain('x@dncc.gov.bd.attacker.com', 'dncc.gov.bd')).toBe(false);
    expect(isOnOfficialDomain('x@gmail.com', 'dncc.gov.bd')).toBe(false);
  });
});

describe('organization roles', () => {
  it('lets reviewers review and verify work but not manage the organization', () => {
    const reviewer = ORGANIZATION_ROLE_PERMISSIONS.ORG_REVIEWER;
    expect(reviewer.has(OrganizationPermission.ReviewReports)).toBe(true);
    expect(reviewer.has(OrganizationPermission.VerifyWork)).toBe(true);
    expect(reviewer.has(OrganizationPermission.ManageMembers)).toBe(false);
    expect(reviewer.has(OrganizationPermission.ManageProfile)).toBe(false);
    expect(reviewer.has(OrganizationPermission.ManageCategories)).toBe(false);
  });

  it('never lets workers verify work (separation of duties)', () => {
    expect(ORGANIZATION_ROLE_PERMISSIONS.WORKER.has(OrganizationPermission.VerifyWork)).toBe(false);
  });
});
