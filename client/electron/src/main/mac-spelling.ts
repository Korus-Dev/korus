import { execFile } from 'node:child_process';

const spellingScript = `
ObjC.import('AppKit');
function run(argv) {
  const word = $(argv[0]);
  const checker = $.NSSpellChecker.sharedSpellChecker;
  const guesses = checker.guessesForWordRangeInStringLanguageInSpellDocumentWithTag(
    $.NSMakeRange(0, word.length), word, checker.language, 0
  );
  return JSON.stringify(ObjC.deepUnwrap(guesses) || []);
}
`;

/** Electron on macOS supplies a misspelling marker but may omit the system's guesses. */
export function macSpellingSuggestions(word: string): Promise<string[]> {
  if (word.length > 100) return Promise.resolve([]);
  return new Promise(resolve => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', spellingScript, '--', word], { timeout: 1000 }, (error, stdout) => {
      if (error) return resolve([]);
      try {
        const guesses: unknown = JSON.parse(stdout);
        resolve(Array.isArray(guesses) ? guesses.filter((guess): guess is string => typeof guess === 'string').slice(0, 8) : []);
      } catch { resolve([]); }
    });
  });
}
