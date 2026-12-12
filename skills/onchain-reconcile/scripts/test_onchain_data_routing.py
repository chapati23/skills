"""Run the balance expression of the DuneSQL reconstruction example in references/onchain-data-routing.md.

SQLite evaluates the final SELECT expression of the example over sample transfers; the
wallet placeholder 0x... becomes the string 'W'. This checks the expression's arithmetic,
not DuneSQL syntax or table names.
"""

import re
import sqlite3
import unittest
from pathlib import Path

REFERENCE = Path(__file__).resolve().parent.parent / "references" / "onchain-data-routing.md"


def balance_expression() -> str:
    text = REFERENCE.read_text(encoding="utf-8")
    block = re.search(r"```sql\n(.*?)```", text, re.S).group(1)
    final_select = block[block.rindex("SELECT") + len("SELECT") : block.rindex("FROM transfers")]
    lines = [line for line in final_select.splitlines() if not line.strip().startswith("--")]
    return "\n".join(lines).replace("0x...", "'W'")


class ReconstructionQueryTest(unittest.TestCase):
    def balance(self, rows):
        db = sqlite3.connect(":memory:")
        db.execute('CREATE TABLE transfers ("from" TEXT, "to" TEXT, value INTEGER)')
        db.executemany("INSERT INTO transfers VALUES (?, ?, ?)", rows)
        return db.execute(f"SELECT {balance_expression()} FROM transfers").fetchone()[0]

    def test_self_transfer_nets_to_zero(self):
        rows = [("X", "W", 10), ("W", "W", 5)]
        self.assertEqual(self.balance(rows), 10)

    def test_deposit_and_withdrawal(self):
        rows = [("X", "W", 10), ("W", "Y", 3)]
        self.assertEqual(self.balance(rows), 7)


if __name__ == "__main__":
    unittest.main()
