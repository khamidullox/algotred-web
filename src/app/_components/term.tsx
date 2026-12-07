// A term of the glossary as a question-mark hint.
import { GLOSSARY, type TermKey } from "../_lib/glossary";
import { Hint } from "./hint";

export function Term({ k }: { k: TermKey }) {
  const term = GLOSSARY[k];
  return <Hint title={term.title}>{term.text}</Hint>;
}
