/**
 * Runs the installer script's counting function over a stand-in directory tree.
 *
 * `heluoCountFiles` (`countFilesScript()` of `scripts/lib/desktop-nsis-direct-extract.mjs`) cannot be run
 * off Windows, and its stack discipline — every level of recursion saves what it uses and has to put each
 * back — is where a mistake would stop every installation. This interprets the instructions that function is
 * written in, as its own text gives them, over a tree of names: what is checked is the function as written.
 * Only what that function uses is understood.
 */

export class SimulationError extends Error {}

/** The script's instructions, each as the tokens of its line: a quoted string, a variable or a bare word. Comments are left out. */
function program(script) {
  return script
    .split('\n')
    .map((raw) => ({ text: raw.trim(), tokens: raw.trim().match(/"[^"]*"|\$\w+|\S+/gu) ?? [] }))
    .filter((line) => line.text !== '' && !line.text.startsWith(';'));
}

/**
 * Execute `heluoCountFiles` over a tree.
 *
 * @param {string} script what `countFilesScript()` returned
 * @param {{root: string, entries: Map<string, string[]>}} tree for a directory, `entries` names what lies directly below it;
 *   a name is a directory when `entries` has it as `${dir}\${name}`, and a file otherwise. Paths use backslashes.
 * @returns {{count: number, stackDepth: number, variables: Map<string, string>}} the count, what is left of the stack,
 *   and every variable as the function left it
 * @throws {SimulationError} for an instruction this does not know, or a stack the function did not put back
 */
export function runCountFunction(script, tree) {
  const lines = program(script);
  const start = lines.findIndex((line) => line.text === 'Function heluoCountFiles');
  const end = lines.findIndex((line, index) => index > start && line.text === 'FunctionEnd');
  if (start < 0 || end < 0) throw new SimulationError('no Function heluoCountFiles … FunctionEnd in the script');

  const variables = new Map();
  const stack = [];
  const handles = new Map();
  const labels = new Map();
  let nextHandle = 1;
  let errors = false;

  const value = (token) => {
    if (token === undefined) throw new SimulationError('an instruction without its operand');
    if (token.startsWith('$')) return variables.get(token.slice(1)) ?? '';
    if (token.startsWith('"')) return token.slice(1, -1).replace(/\$(\w+)/gu, (whole, name) => variables.get(name) ?? '');
    return token;
  };
  /** A variable is where an instruction writes; a variable it read starts with `$`, and it is named without it. */
  const set = (token, text) => {
    if (token === undefined || !token.startsWith('$')) throw new SimulationError(`cannot write to ${token}`);
    variables.set(token.slice(1), text);
  };
  /** A path without the `\\?\` prefix the installer counts through, so that both spellings name the same directory. */
  const plain = (name) => name.replace(/^\\\\\?\\/u, '');
  /** The tree's spelling of a directory, or undefined when there is no such directory. */
  const directory = (name) => [...tree.entries.keys()].find((key) => plain(key).toLowerCase() === plain(name).toLowerCase());
  const below = (name) => tree.entries.get(directory(name) ?? name) ?? [];
  const label = (name) => {
    if (!labels.has(name)) throw new SimulationError(`no label ${name}`);
    return labels.get(name);
  };

  /** Where the block an `${if}` at `at` ends: its `${else}` at the same depth if it has one, and its `${endif}`. */
  const blockEnd = (at) => {
    let depth = 0;
    let branch = -1;
    for (let index = at + 1; index < lines.length; index += 1) {
      const head = lines[index].tokens[0];
      if (head === '${if}') depth += 1;
      else if (head === '${endif}') {
        if (depth === 0) return { branch, endif: index };
        depth -= 1;
      } else if (head === '${else}' && depth === 0) branch = index;
    }
    throw new SimulationError('a block that does not end');
  };

  /** What a `${if}` or an `${andif}` asks: whether something lies below a directory, or whether two values differ. */
  const condition = (tokens) => {
    if (tokens[0] === '${FileExists}') {
      const pattern = value(tokens[1]);
      if (!pattern.endsWith('\\*.*')) throw new SimulationError(`${FileExists} ${pattern}: only "something below" is written in the function`);
      const name = pattern.slice(0, -4);
      return directory(name) !== undefined && below(name).length > 0;
    }
    if (tokens[1] === '!=') return value(tokens[0]) !== value(tokens[2]);
    throw new SimulationError(`a condition this does not know: ${tokens.join(' ')}`);
  };

  const run = (from, to) => {
    let index = from;
    while (index < to) {
      const { tokens } = lines[index];
      const [head] = tokens;
      index += 1;
      switch (head) {
        case 'Exch': {
          const top = stack.pop();
          if (tokens[1] === undefined) {
            const second = stack.pop();
            stack.push(top, second);
          } else {
            stack.push(variables.get(tokens[1].slice(1)) ?? '');
            set(tokens[1], top);
          }
          break;
        }
        case 'Push':
          stack.push(value(tokens[1]));
          break;
        case 'Pop':
          set(tokens[1], stack.pop());
          break;
        case 'StrCpy':
          set(tokens[1], value(tokens[2]));
          break;
        case 'IntOp': {
          const [target, left, operator, right] = tokens.slice(1);
          if (operator !== '+') throw new SimulationError(`IntOp ${operator}`);
          set(target, String(Number(value(left)) + Number(value(right))));
          break;
        }
        case 'ClearErrors':
          errors = false;
          break;
        case 'IfErrors':
          if (errors) index = label(tokens[1]);
          break;
        case 'Goto':
          index = label(tokens[1]);
          break;
        case 'StrCmp':
          if (value(tokens[1]) === value(tokens[2])) index = label(tokens[3]);
          break;
        case 'FindFirst': {
          const pattern = value(tokens[3]);
          if (!pattern.endsWith('\\*.*')) throw new SimulationError(`FindFirst ${pattern}`);
          const list = below(pattern.slice(0, -4));
          const handle = String(nextHandle++);
          handles.set(handle, { list, at: list.length === 0 ? 0 : 1 });
          set(tokens[1], handle);
          set(tokens[2], list[0] ?? '');
          if (list.length === 0) errors = true;
          break;
        }
        case 'FindNext': {
          const found = handles.get(value(tokens[1]));
          if (found === undefined) throw new SimulationError('FindNext on a handle FindFirst did not give');
          const name = found.list[found.at];
          if (name === undefined) errors = true;
          else found.at += 1;
          set(tokens[2], name ?? '');
          break;
        }
        case 'FindClose':
          handles.delete(value(tokens[1]));
          break;
        case 'Call': {
          const into = lines.findIndex((line) => line.text === `Function ${tokens[1]}`);
          const until = lines.findIndex((line, at) => at > into && line.text === 'FunctionEnd');
          if (into < 0 || until < 0) throw new SimulationError(`Call ${tokens[1]}: no such function`);
          run(into + 1, until);
          break;
        }
        case '${if}': {
          const at = index - 1;
          let holds = condition(tokens.slice(1));
          // The `${andif}` lines of a condition continue the `${if}` above them.
          while (lines[index]?.tokens[0] === '${andif}') {
            holds = holds && condition(lines[index].tokens.slice(1));
            index += 1;
          }
          const block = blockEnd(at);
          if (holds) run(index, block.branch >= 0 ? block.branch : block.endif);
          else if (block.branch >= 0) run(block.branch + 1, block.endif);
          index = block.endif + 1;
          break;
        }
        case '${andif}':
          throw new SimulationError('an ${andif} without its ${if}');
        case '${else}':
        case '${endif}':
          throw new SimulationError('the end of a block walked into: only the block decides where it goes on');
        default:
          // A label names the line after it.
          if (head.endsWith(':')) break;
          throw new SimulationError(`an instruction this does not know: ${head}`);
      }
    }
  };

  for (const line of lines.slice(start + 1, end)) {
    if (line.tokens[0]?.endsWith(':')) labels.set(line.tokens[0].slice(0, -1), lines.indexOf(line) + 1);
  }
  stack.push(tree.root);
  run(start + 1, end);
  if (stack.length !== 1) throw new SimulationError(`the function left ${stack.length} things on the stack, not its count alone`);
  return { count: Number(stack[0]), stackDepth: stack.length, variables };
}
