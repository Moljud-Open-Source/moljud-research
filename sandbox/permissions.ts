import type { Secrets } from "../deps/secrets.ts";

// Who may do what is decided by each installation, from what Chancela says
// about a person: their e-mail and their props. Nothing here knows the props
// of any organization: the rules come from two settings.
//
//   RESEARCH_EDITORS   who may create buckets and edit their own
//   RESEARCH_MANAGERS  who may see, create and edit any bucket, and keep the tag catalog
//
// Everyone else, signed in or not, reads public buckets. Managers are editors too.
// Being an administrator or the root of Chancela itself gives no power here.
//
// A setting is a list of conditions separated by commas; whoever meets any of
// them has the power. A condition is `name=value`:
//
//   email=ana@example.com         one person
//   email=*@example.com           everyone with an e-mail of that domain
//   role=editor                   a prop of the person in Chancela
//   backoffice.usertype=lawyer    a prop inside another prop (each dot goes one level down)
//   research.manager=true         a prop that is true (numbers work the same way)
//
// A prop that is a list matches when one of its items is the value. Spaces
// around names and values are ignored; e-mails ignore case, props do not.
// Unset or empty means nobody. A setting that cannot be read grants nothing,
// and the Worker's log says why.

export const EDITORS = "RESEARCH_EDITORS";
export const MANAGERS = "RESEARCH_MANAGERS";

/** What Chancela says about a person. */
export type Person = { email: string; props: unknown };

/** The powers of a person in the research. */
export type Powers = { editor: boolean; manager: boolean };

type Condition = { path: string[]; value: string };

const NAME = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

/** The conditions of a setting, or a description of what is wrong with it. */
export function parseRule(text: string): Condition[] | { problem: string } {
  const conditions: Condition[] = [];
  for (const part of text.split(",")) {
    const condition = part.trim();
    if (condition === "") continue;
    const equals = condition.indexOf("=");
    const name = equals < 0 ? "" : condition.slice(0, equals).trim();
    const value = equals < 0 ? "" : condition.slice(equals + 1).trim();
    if (!NAME.test(name) || value === "") return { problem: `"${condition}" is not in the form name=value` };
    conditions.push({ path: name.split("."), value });
  }
  return conditions;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const scalar = (value: unknown) => typeof value === "string" || typeof value === "number" || typeof value === "boolean";

function emailMatches(email: string, wanted: string): boolean {
  const address = email.toLowerCase();
  const pattern = wanted.toLowerCase();
  return pattern.startsWith("*@") ? address.endsWith(pattern.slice(1)) : address === pattern;
}

function meets(person: Person, condition: Condition): boolean {
  if (condition.path.length === 1 && condition.path[0] === "email") return emailMatches(person.email, condition.value);
  let value: unknown = person.props;
  for (const key of condition.path) {
    if (!isObject(value) || !Object.hasOwn(value, key)) return false;
    value = value[key];
  }
  const same = (item: unknown) => scalar(item) && String(item) === condition.value;
  return Array.isArray(value) ? value.some(same) : same(value);
}

/** Whether a person meets the rule in setting `name`. Unset, empty or unreadable: no. */
function granted(secrets: Secrets, name: string, person: Person): boolean {
  let text: string;
  try {
    text = secrets.get(name);
  } catch {
    return false;
  }
  const rule = parseRule(text);
  if (!Array.isArray(rule)) {
    console.error(`${name}: ${rule.problem}. Nobody gets this power until it is fixed.`);
    return false;
  }
  return rule.some((condition) => meets(person, condition));
}

export function powersOf(secrets: Secrets, person: Person): Powers {
  const manager = granted(secrets, MANAGERS, person);
  return { manager, editor: manager || granted(secrets, EDITORS, person) };
}
