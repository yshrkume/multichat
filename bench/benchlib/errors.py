class Failed(Exception):
    """A measurement that produced no number. The message is recorded and counted, never replaced by a guess."""
