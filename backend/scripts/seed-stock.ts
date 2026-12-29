// Prints SQL that adds a stock row for every product that has none. Rows that exist keep their
// count, so it is safe to run after adding an artwork. Usage: tsx seed-stock.ts [starting count]
import { variants } from '../../src/domain/shop';

const count = Number(process.argv[2] ?? 0);
if (!Number.isInteger(count) || count < 0) throw new Error('The count must be 0 or more.');
const rows = [...variants.keys()].map((id) => `('${id}', ${count})`).join(',\n');
console.log(`INSERT INTO stock (variant_id, available) VALUES\n${rows}\nON CONFLICT DO NOTHING;`);
