# ruff: noqa: E501
import os  # noqa: F401
x: int = "a"  # type: ignore[assignment]
y = os.getcwd()  # pyright: ignore[reportUnknownVariableType]
s = "// eslint-disable"
