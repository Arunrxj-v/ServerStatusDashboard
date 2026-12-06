"""Rate math and priming semantics of the shared RateSampler (spec case a)."""

from app.collectors.base import RateSampler
from conftest import FakeClock


def test_first_call_primes_and_returns_none():
    sampler = RateSampler(FakeClock(step=2.0))
    assert sampler.sample({"rx": 100}) is None


def test_rates_are_delta_over_elapsed():
    clock = FakeClock(step=2.0)
    sampler = RateSampler(clock)
    sampler.sample({"rx": 100})
    sample = sampler.sample({"rx": 160})
    assert sample is not None
    assert sample.elapsed_seconds == 2.0
    assert sample.rates["rx"] == 30.0  # (160 - 100) / 2


def test_multiple_counters():
    clock = FakeClock(step=0.5)
    sampler = RateSampler(clock)
    sampler.sample({"rx": 10, "tx": 5})
    sample = sampler.sample({"rx": 20, "tx": 5})
    assert sample.rates["rx"] == 20.0
    assert sample.rates["tx"] == 0.0  # genuinely idle, measured over a real window


def test_counter_reset_yields_none_and_reprimes():
    clock = FakeClock(step=1.0)
    sampler = RateSampler(clock)
    sampler.sample({"rx": 100})
    sample = sampler.sample({"rx": 40})  # device re-attached: counter went backwards
    assert sample.rates["rx"] is None  # never a negative or fabricated rate
    sample = sampler.sample({"rx": 80})
    assert sample.rates["rx"] == 40.0  # re-primed against the new baseline


def test_new_counter_primes_for_one_window():
    clock = FakeClock(step=1.0)
    sampler = RateSampler(clock)
    sampler.sample({"rx": 100})
    sample = sampler.sample({"rx": 150, "tx": 7})
    assert sample.rates["rx"] == 50.0
    assert sample.rates["tx"] is None  # unknown baseline -> no rate yet
    sample = sampler.sample({"rx": 160, "tx": 9})
    assert sample.rates["rx"] == 10.0
    assert sample.rates["tx"] == 2.0


def test_zero_elapsed_returns_none():
    clock = FakeClock(step=0.0)
    sampler = RateSampler(clock)
    sampler.sample({"rx": 100})
    assert sampler.sample({"rx": 150}) is None


def test_none_counter_values_are_ignored():
    clock = FakeClock(step=1.0)
    sampler = RateSampler(clock)
    assert sampler.sample({"rx": None, "tx": 5}) is None  # first call primes regardless
    sample = sampler.sample({"rx": None, "tx": 10})
    assert "rx" not in sample.rates
    assert sample.rates["tx"] == 5.0
