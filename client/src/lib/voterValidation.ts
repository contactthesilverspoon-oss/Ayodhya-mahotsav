export interface VoterInfoFormValues {
  fullName: string;
  verifiedEmail: string;
  age: string;
  residentialAddress: string;
  phone: string;
}

export type VoterInfoFieldName =
  | 'fullName'
  | 'verifiedEmail'
  | 'age'
  | 'residentialAddress'
  | 'phone';

export type VoterInfoFieldErrors = Partial<Record<VoterInfoFieldName, string>>;

export function parseAndValidateIndianPhone(rawPhone: string): string | null {
  const stripped = rawPhone.trim().replace(/[\s\-().]+/g, '');
  const match = /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(stripped);
  if (!match) {
    return null;
  }
  return `+91${match[1]!}`;
}

export function parseStrictAdultAge(rawAge: string): number | null {
  const trimmed = rawAge.trim();
  if (!/^\d{1,3}$/.test(trimmed)) {
    return null;
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(num) || num < 18 || num > 120) {
    return null;
  }
  return num;
}

export function validateVoterInfoForm(
  values: VoterInfoFormValues
): {
  valid: boolean;
  errors: VoterInfoFieldErrors;
  normalized: {
    fullName: string;
    email: string;
    age: number | null;
    residentialAddress: string;
    phone: string | null;
  };
} {
  const errors: VoterInfoFieldErrors = {};
  const trimmedName = values.fullName.trim();
  const trimmedEmail = values.verifiedEmail.trim().toLowerCase();
  const trimmedAddress = values.residentialAddress.trim();

  if (trimmedName.length < 2) {
    errors.fullName = 'Full name is required (at least 2 characters).';
  } else if (trimmedName.length > 120) {
    errors.fullName = 'Full name must not exceed 120 characters.';
  } else if (!/(?:[\p{L}].*){2}/u.test(trimmedName)) {
    errors.fullName = 'Please enter a valid full name with letters.';
  }

  if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    errors.verifiedEmail = 'Verified Google email address is required.';
  }

  const parsedAge = parseStrictAdultAge(values.age);
  if (!values.age.trim()) {
    errors.age = 'Age is required.';
  } else if (!/^\d+$/.test(values.age.trim())) {
    errors.age = 'Age must be a whole number (no decimals or letters).';
  } else {
    const rawNum = Number.parseInt(values.age.trim(), 10);
    if (rawNum < 18) {
      errors.age = 'Voters must be at least 18 years old.';
    } else if (rawNum > 120) {
      errors.age = 'Please enter a valid age between 18 and 120.';
    }
  }

  if (!trimmedAddress) {
    errors.residentialAddress = 'Full residential address is required.';
  } else if (trimmedAddress.length < 10) {
    errors.residentialAddress =
      'Please enter your complete residential address (at least 10 characters).';
  } else if (trimmedAddress.length > 400) {
    errors.residentialAddress =
      'Residential address must not exceed 400 characters.';
  } else if (!/(?:[\p{L}\d].*){5}/u.test(trimmedAddress)) {
    errors.residentialAddress =
      'Please include complete street, locality, city, or PIN details.';
  }

  const canonicalPhone = parseAndValidateIndianPhone(values.phone);
  if (!values.phone.trim()) {
    errors.phone = 'Indian phone number is required.';
  } else if (!canonicalPhone) {
    errors.phone =
      'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9 (optional +91).';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      fullName: trimmedName,
      email: trimmedEmail,
      age: parsedAge,
      residentialAddress: trimmedAddress,
      phone: canonicalPhone,
    },
  };
}
