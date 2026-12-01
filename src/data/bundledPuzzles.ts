import { parsePuzzleCsv } from './csvParser';
import type { Puzzle } from '../domain/models';

/**
 * Historical Bitcoin Puzzle active snapshot (#71-#160, excluding solved multiples of 5 through #130).
 * Balances reflect static reference snapshot metadata (no live network fetches).
 */
export const BUNDLED_ACTIVE_CSV = `id,title,address,balanceBTC,startHex,endHex
71,Puzzle 71,1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU,7.10,400000000000000000,7fffffffffffffffff
72,Puzzle 72,1JTK7s9YVYywfm5XUH7RNhHJH1LshCaRFR,7.20,800000000000000000,ffffffffffffffffff
73,Puzzle 73,12VVRNPi4SJqUTsp6FmqDqY5sGosDtysn4,7.30,1000000000000000000,1ffffffffffffffffff
74,Puzzle 74,1FWGcVDK3JGzCC3WtkYetULPszMaK2Jksv,7.40,2000000000000000000,3ffffffffffffffffff
76,Puzzle 76,1DJh2eHFYQfACPmrvpyWc8MSTYKh7w9eRF,7.60,8000000000000000000,fffffffffffffffffff
77,Puzzle 77,1Bxk4CQdqL9p22JEtDfdXMsng1XacifUtE,7.70,10000000000000000000,1fffffffffffffffffff
78,Puzzle 78,15qF6X51huDjqTmF9BJgxXdt1xcj46Jmhb,7.80,20000000000000000000,3fffffffffffffffffff
79,Puzzle 79,1ARk8HWJMn8js8tQmGUJeQHjSE7KRkn2t8,7.90,40000000000000000000,7fffffffffffffffffff
81,Puzzle 81,15ANYzzCp5BFHcCnVFzXqyibpzgPLWaD8b,8.10,100000000000000000000,1ffffffffffffffffffff`;

/**
 * Historical Bitcoin Puzzle archive set (#1-#70, 0.00 BTC solved reference vectors).
 * Lower-bit puzzles (#1, #10, #11, #12, #15) execute rapidly in-browser for verification demos.
 */
export const BUNDLED_ARCHIVE_CSV = `id,title,address,balanceBTC,startHex,endHex
1,Puzzle 1 (Test Vector),1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH,0.00,1,1
2,Puzzle 2 (Test Vector),1CUNEBjYrCn2y1SdiUMohaKUi4wpP326Lb,0.00,2,3
5,Puzzle 5 (Test Vector),1E6NuFjCi27W5zoXg8TRdcSRq84zJeBW3k,0.00,10,1f
10,Puzzle 10,1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe,0.00,200,3ff
11,Puzzle 11,1PgQVLmst3Z314JrQn5TNiys8Hc38TcXJu,0.00,400,7ff
12,Puzzle 12,1DBaumZxUkM4qMQRt2LVWyFJq5kDtSZQot,0.00,800,fff
15,Puzzle 15,1QCbW9HWnwQWiQqVo5exhAnmfqKRrCRsvW,0.00,4000,7fff
20,Puzzle 20,1HsMJxNiV7TLxmoF6uJNkydxPFDog4NQum,0.00,80000,fffff
30,Puzzle 30,1LHtnpd8nU5VHEMkG2TMYYNUjjLc992bps,0.00,20000000,3fffffff
40,Puzzle 40,1EeAxcprB2PpCnr34VfZdFrkUWuxyiNEFv,0.00,8000000000,ffffffffff
50,Puzzle 50,1MEzite4ReNuWaL5Ds17ePKt2dCxWEofwk,0.00,2000000000000,3ffffffffffff
60,Puzzle 60,16jY7qLJnxb7CHZyqBP8qca9d51gAjyXQN,0.00,800000000000000,fffffffffffffff
66,Puzzle 66,13zb1hQbWVsc2S7ZTZnP2G4undNNpdh5so,0.00,20000000000000000,3ffffffffffffffff
67,Puzzle 67,1BY8GQbnueYofwSuFAT3USAhGjPrkxDdW9,0.00,40000000000000000,7ffffffffffffffff
68,Puzzle 68,1MVDYgVaSN6iKKEsbzRUAYFrYJadLYZvvZ,0.00,80000000000000000,fffffffffffffffff
69,Puzzle 69,19vkiEajfhuZ8bs8Zu2jgmC6oqZbWqhxhG,0.00,100000000000000000,1fffffffffffffffff
70,Puzzle 70,19YZECXj3SxEZMoUeJ1yiPsw8xANe7M7QR,0.00,200000000000000000,3fffffffffffffffff`;

export function loadBundledPuzzles(): Puzzle[] {
  const active = parsePuzzleCsv(BUNDLED_ACTIVE_CSV, 'BUNDLED_ACTIVE').puzzles;
  const archive = parsePuzzleCsv(BUNDLED_ARCHIVE_CSV, 'BUNDLED_ARCHIVE').puzzles;
  return [...archive, ...active].sort((a, b) => a.id - b.id);
}
