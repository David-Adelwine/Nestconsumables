import type { AppUserContext } from "./get-user-context";

export type AccountIdentity = Pick<AppUserContext, "fullName" | "email">;

export function getAccountIdentity({ fullName, email }: AccountIdentity) {
  const name = fullName?.trim() || null;
  const address = email?.trim() || null;
  const words = name?.split(/\s+/) ?? [];
  const [first] = Array.from(words[0] ?? "");
  const [last] = Array.from(words.length > 1 ? words.at(-1) ?? "" : "");
  const initials = first ? first + (last ?? "") : Array.from(address ?? "")[0] || "N";

  return {
    name,
    email: address,
    displayName: name || address || "My account",
    initials: initials.toLocaleUpperCase(),
  };
}
