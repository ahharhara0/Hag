import type { Puzzle, PuzzleSource } from '../domain/models';

export interface CsvParseResult {
  puzzles: Puzzle[];
  skippedRows: number;
}

export function parsePuzzleCsv(csvText: string, source: PuzzleSource): CsvParseResult {
  const puzzles: Puzzle[] = [];
  let skippedRows = 0;

  const lines = csvText.split(/\r?\n/);
  let isFirstNonEmpty = true;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (isFirstNonEmpty) {
      isFirstNonEmpty = false;
      if (line.toLowerCase().startsWith('id,')) {
        continue;
      }
    }

    const columns = line.split(',').map((col) => col.trim());
    if (columns.length < 6) {
      skippedRows++;
      continue;
    }

    const id = Number.parseInt(columns[0], 10);
    const title = columns[1];
    const address = columns[2];
    const balanceBtc = columns[3] || '0.00';
    const startHex = columns[4].replace(/^0[xX]/, '');
    const endHex = columns[5].replace(/^0[xX]/, '');

    if (!Number.isFinite(id) || id <= 0 || !title || !address || !startHex || !endHex) {
      skippedRows++;
      continue;
    }

    puzzles.push({
      id,
      title,
      address,
      balanceBtc,
      startHex,
      endHex,
      source,
    });
  }

  return { puzzles, skippedRows };
}
