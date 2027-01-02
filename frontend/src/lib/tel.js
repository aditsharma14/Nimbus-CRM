// A tap-to-call link: the number as dialled, without the spaces and brackets people type.
export const telHref = (phone) => `tel:${String(phone).replace(/[^+\d*#]/g, '')}`
