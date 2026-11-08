The backend tests in CI run on two workers instead of one per runner core,
so jobs sharing the runner no longer starve each other.
