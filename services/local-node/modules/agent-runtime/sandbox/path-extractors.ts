import path from 'node:path';
import { reviewShellText } from '../command-review.js';
import { symlinkOperands } from '../command-risk-policy.js';





function runPaths(value: unknown): string[] {
  const args = value as { workdir?: string; argv?: string[] } | undefined;
  const cwd = args?.workdir ?? '.';
  const paths = [cwd];
  let operandCwd = cwd;
  let operandsOnly = false;
  if (!Array.isArray(args?.argv)) return paths;
  
  
  const symlink = symlinkOperands(args.argv);
  const linkDir = symlink && !path.isAbsolute(symlink.link) &&
      !symlink.link.startsWith('~') && !symlink.link.includes('\0')
    ? path.dirname(path.join(cwd, symlink.link))
    : null;
  const relativeToCwd = (operand: string, base = operandCwd) => {
    
    if (operand.includes('\0') || operand.startsWith('~') || path.isAbsolute(operand)) return operand;
    return path.join(base, operand);
  };
  const pushOperand = (operand: string, index: number) =>
    paths.push(relativeToCwd(
      operand,
      index === symlink?.targetIndex && linkDir ? linkDir : operandCwd,
    ));
  for (const [index, token] of args.argv.entries()) {
    if (typeof token !== 'string') continue;
    if (index === 0) {
      if (token.includes('/') || token.includes('\\') || token.includes('\0')) paths.push(relativeToCwd(token));
      continue;
    }
    
    if (operandsOnly) {
      pushOperand(token, index);
      continue;
    }
    
    if (args.argv[0] === 'git' && (args.argv[index - 1] === '-C' || /^-C.+/.test(token))) {
      operandCwd = relativeToCwd(token.startsWith('-C') ? token.slice(2) : token);
      paths.push(operandCwd);
      continue;
    }
    if (token === '--') {
      operandsOnly = true;
      continue;
    }
    if (!token.startsWith('-')) pushOperand(token, index);
    else {
      const equals = token.indexOf('=');
      if (equals >= 0) paths.push(relativeToCwd(token.slice(equals + 1)));
      else if (/^-[CIof].+/.test(token)) paths.push(relativeToCwd(token.slice(2)));
    }
  }
  return paths;
}

export const PATH_EXTRACTORS: Record<string, (args: unknown, workspaceRoot: string) => string[]> = {
  'run': runPaths,
  'file.read':   (a) => [(a as any)?.path].filter(Boolean),
  'file.write':  (a) => [(a as any)?.path].filter(Boolean),
  edit: (a) => [(a as any)?.path].filter(Boolean),
  'file.edit':  (a) => [(a as any)?.file_path].filter(Boolean),
  'file.multi_edit': (a) => [(a as any)?.file_path].filter(Boolean),
  'file.delete': (a) => [(a as any)?.path].filter(Boolean),
  'rg': (a) => [(a as any)?.path ?? '.'].filter(Boolean),
  'file.list': (a) => [(a as any)?.path ?? '.'].filter(Boolean),
  'file.glob': (a) => [(a as any)?.path ?? '.'].filter(Boolean),
  'diff.read':   () => ['.'],
  'bash':        (a, workspaceRoot) => {
    const args = a as { workdir?: string; command?: string } | undefined;
    
    
    const cwd = path.resolve(workspaceRoot, args?.workdir ?? '.');
    const paths = [cwd];
    if (typeof args?.command === 'string' && args.command.trim()) {
      const seen = new Set<string>();
      reviewShellText(args.command, {
        cwd,
        
        
        checkPath(absolute) {
          seen.add(absolute);
          return { kind: 'ok' };
        },
        shadowedExecutable: () => null,
      });
      paths.push(...seen);
    }
    return paths;
  },
  
  'python.run':  (a) => [(a as any)?.workdir].filter(Boolean),
};

