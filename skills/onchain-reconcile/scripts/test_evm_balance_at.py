"""Regression tests for evm_balance_at.py. No network: cast is replaced by stubs."""

import subprocess
import unittest
from unittest import mock

import evm_balance_at as eba

SECRET_URL = "https://user:SECRETPW@rpc.example.invalid:8443/v2/SECRETKEY?apikey=SECRETQ"


class ParseIntTest(unittest.TestCase):
    def test_annotated_uint_keeps_the_exact_integer(self):
        # cast 1.9 prints a decoded uint256 with a display annotation.
        self.assertEqual(eba.parse_int("1000000000000000000 [1e18]"), 10**18)

    def test_plain_and_hex_integers(self):
        self.assertEqual(eba.parse_int("18"), 18)
        self.assertEqual(eba.parse_int("0x12"), 18)

    def test_unexpected_output_is_rejected(self):
        for output in ("balance: 5 wei", "1 2", "Error 42", ""):
            with self.assertRaises(ValueError, msg=output):
                eba.parse_int(output)


class RpcCredentialTest(unittest.TestCase):
    def test_redaction_keeps_only_scheme_host_and_port(self):
        self.assertEqual(eba.redact_rpc(SECRET_URL), "https://rpc.example.invalid:8443")
        self.assertEqual(eba.redact_rpc("https://eth.example.invalid/v2/SECRETKEY"), "https://eth.example.invalid")

    def test_cast_gets_the_url_from_the_environment_not_the_arguments(self):
        completed = subprocess.CompletedProcess([], 0, stdout="7\n", stderr="")
        with mock.patch.object(eba.subprocess, "run", return_value=completed) as run:
            self.assertEqual(eba.run_cast(["block-number"], False, SECRET_URL), "7")
        argv = run.call_args.args[0]
        self.assertEqual(argv, ["cast", "block-number"])
        self.assertNotIn("SECRET", " ".join(argv))
        self.assertEqual(run.call_args.kwargs["env"]["ETH_RPC_URL"], SECRET_URL)

    def test_cast_errors_are_sanitized(self):
        message = f"error sending request for url ({SECRET_URL}): path /v2/SECRETKEY"
        completed = subprocess.CompletedProcess([], 1, stdout="", stderr=message)
        with mock.patch.object(eba.subprocess, "run", return_value=completed):
            with self.assertRaises(RuntimeError) as raised:
                eba.run_cast(["block-number"], False, SECRET_URL)
        self.assertNotIn("SECRET", str(raised.exception))


class ResolveBlockAtTest(unittest.TestCase):
    # Block n has timestamp 1000 + 12 * n; blocks 0 to 50 exist.
    @staticmethod
    def chain(number):
        if number < 0 or number > 50:
            raise RuntimeError("block not found")
        return 1000 + 12 * number

    LATEST = 50

    def test_closest_block_after_the_cutoff_steps_back(self):
        # find-block for 1245 returns block 21 (1252), the closest block, after the cutoff.
        self.assertEqual(eba.resolve_block_at(1245, 21, self.chain, self.LATEST), (20, 1240))

    def test_earlier_candidate_moves_forward_to_the_last_block_before_the_cutoff(self):
        self.assertEqual(eba.resolve_block_at(1245, 19, self.chain, self.LATEST), (20, 1240))

    def test_exact_match_and_chain_head(self):
        self.assertEqual(eba.resolve_block_at(1240, 20, self.chain, self.LATEST), (20, 1240))
        self.assertEqual(eba.resolve_block_at(9999, 50, self.chain, self.LATEST), (50, 1600))

    def test_forward_walk_stops_at_the_latest_block_without_reading_past_it(self):
        reads = []

        def chain(number):
            reads.append(number)
            return self.chain(number)

        self.assertEqual(eba.resolve_block_at(9999, 48, chain, self.LATEST), (50, 1600))
        self.assertNotIn(51, reads)

    def test_block_read_error_in_the_forward_walk_propagates(self):
        # A rate limit on block 21 must not end the walk at block 20; the right block is 25.
        def chain(number):
            if number == 21:
                raise RuntimeError("429 Too Many Requests")
            return self.chain(number)

        with self.assertRaisesRegex(RuntimeError, "429"):
            eba.resolve_block_at(1300, 20, chain, self.LATEST)

    def test_each_direction_has_its_own_step_budget(self):
        # The backward walk uses all 3 steps (23 to 20); the forward check must still run.
        self.assertEqual(eba.resolve_block_at(1245, 23, self.chain, self.LATEST, max_steps=3), (20, 1240))
        self.assertEqual(eba.resolve_block_at(1245, 17, self.chain, self.LATEST, max_steps=3), (20, 1240))
        with self.assertRaisesRegex(RuntimeError, "could not settle"):
            eba.resolve_block_at(1245, 16, self.chain, self.LATEST, max_steps=3)

    def test_cutoff_before_genesis_fails(self):
        with self.assertRaises(RuntimeError):
            eba.resolve_block_at(10, 0, self.chain, self.LATEST)


if __name__ == "__main__":
    unittest.main()
