import { Resolver } from "node:dns/promises";

/**
 * What the public DNS says of a name. An empty answer means there is no such record; a lookup that got no answer
 * throws, so nothing is ever taken for missing because a resolver was down.
 */
export interface DomainDns {
  mx(name: string): Promise<{ host: string; priority: number }[]>;
  /** Each record whole, however many strings it is cut into. */
  txt(name: string): Promise<string[]>;
  hasNs(name: string): Promise<boolean>;
}

/** Answers that say there is nothing there, rather than that nobody answered. */
const NOTHING = new Set(["ENODATA", "ENOTFOUND"]);

export function createDomainDns(): DomainDns {
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  const orNone = async <T>(lookup: Promise<T[]>): Promise<T[]> => {
    try {
      return await lookup;
    } catch (error) {
      if (NOTHING.has(String((error as { code?: unknown }).code))) return [];
      throw error;
    }
  };
  return {
    mx: async (name) =>
      (await orNone(resolver.resolveMx(name))).map((r) => ({ host: r.exchange.toLowerCase(), priority: r.priority })),
    txt: async (name) => (await orNone(resolver.resolveTxt(name))).map((parts) => parts.join("")),
    hasNs: async (name) => (await orNone(resolver.resolveNs(name))).length > 0,
  };
}
