import { describe, expect, it } from 'vitest';
import {
  parseAndValidateIndianPhone,
  parseStrictAdultAge,
  validateVoterInfoForm,
} from '../src/lib/voterValidation';

describe('Mandatory Voter Information Form Validation', () => {
  it('accepts valid complete Indian voter fields and canonicalizes Indian phone numbers', () => {
    expect(parseAndValidateIndianPhone('9876543210')).toBe('+919876543210');
    expect(parseAndValidateIndianPhone('+91 98765-43210')).toBe('+919876543210');
    expect(parseAndValidateIndianPhone('09876543210')).toBe('+919876543210');
    expect(parseStrictAdultAge('18')).toBe(18);
    expect(parseStrictAdultAge('45')).toBe(45);

    const res = validateVoterInfoForm({
      fullName: 'Ananya Verma',
      verifiedEmail: 'ananya.verma@gmail.com',
      age: '22',
      residentialAddress: '14 Civil Lines, Near Ram Mandir, Ayodhya, UP 224001',
      phone: '9876543210',
    });

    expect(res.valid).toBe(true);
    expect(res.errors).toEqual({});
    expect(res.normalized).toEqual({
      fullName: 'Ananya Verma',
      email: 'ananya.verma@gmail.com',
      age: 22,
      residentialAddress: '14 Civil Lines, Near Ram Mandir, Ayodhya, UP 224001',
      phone: '+919876543210',
    });
  });

  it('rejects missing fields, minors, decimals, invalid Indian phones, and short addresses with per-field messages', () => {
    const missing = validateVoterInfoForm({
      fullName: '',
      verifiedEmail: '',
      age: '',
      residentialAddress: '',
      phone: '',
    });
    expect(missing.valid).toBe(false);
    expect(missing.errors.fullName).toBeDefined();
    expect(missing.errors.verifiedEmail).toBeDefined();
    expect(missing.errors.age).toBeDefined();
    expect(missing.errors.residentialAddress).toBeDefined();
    expect(missing.errors.phone).toBeDefined();

    const invalidTypes = validateVoterInfoForm({
      fullName: 'A',
      verifiedEmail: 'voter@example.com',
      age: '17',
      residentialAddress: 'Short',
      phone: '1234567890',
    });
    expect(invalidTypes.valid).toBe(false);
    expect(invalidTypes.errors.fullName).toContain('at least 2');
    expect(invalidTypes.errors.age).toContain('18');
    expect(invalidTypes.errors.residentialAddress).toContain('at least 10');
    expect(invalidTypes.errors.phone).toContain('Indian mobile');

    const decimalAge = validateVoterInfoForm({
      fullName: 'Valid Name',
      verifiedEmail: 'voter@example.com',
      age: '19.5',
      residentialAddress: '14 Ram Path, Civil Lines, Ayodhya',
      phone: '+14155552671',
    });
    expect(decimalAge.valid).toBe(false);
    expect(decimalAge.errors.age).toContain('whole number');
    expect(decimalAge.errors.phone).toContain('Indian mobile');
  });
});
