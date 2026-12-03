type RegistrationContactInput = {
     contact_pointer?: unknown;
     mobile_number?: unknown;
     relativecontactnumber?: unknown;
};

export function hasPrimaryRegistrationContact(data: RegistrationContactInput): boolean {
     const contact = data.contact_pointer === 'relative' ? data.relativecontactnumber : data.mobile_number;
     return (typeof contact === 'string' || typeof contact === 'number') && String(contact).trim().length > 0;
}

export function isRegistrationContactMissing(required: boolean, data: RegistrationContactInput): boolean {
     return required && !hasPrimaryRegistrationContact(data);
}
