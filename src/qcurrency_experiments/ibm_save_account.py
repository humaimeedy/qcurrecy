from __future__ import annotations

from getpass import getpass

from qiskit_ibm_runtime import QiskitRuntimeService


def main() -> None:
    print("The API key is entered locally and is not printed or stored in this project.")
    token = getpass("IBM Quantum Platform API key: ").strip()
    if not token:
        raise SystemExit("No API key entered; account was not changed.")
    if len(token) != 44:
        raise SystemExit(
            "IBM Quantum Platform API keys contain 44 characters. "
            "Create a new API key from the IBM Quantum Platform Home dashboard "
            "and run this command again."
        )
    instance = input("IBM service instance CRN (press Enter to use automatic Open-plan selection): ").strip()
    arguments = {
        "channel": "ibm_quantum_platform",
        "token": token,
        "name": "qcurrency-open",
        "set_as_default": True,
        "overwrite": True,
    }
    if instance:
        arguments["instance"] = instance
    else:
        arguments["plans_preference"] = ["open"]
    QiskitRuntimeService.save_account(**arguments)
    try:
        QiskitRuntimeService(name="qcurrency-open")
    except Exception as error:
        raise SystemExit(
            "The credential was saved locally, but IBM rejected it during validation. "
            "Create a new 44-character API key from the IBM Quantum Platform Home "
            "dashboard and run this command again."
        ) from error
    print(
        "IBM account saved and validated as qcurrency-open. "
        "No credential was written to the project."
    )


if __name__ == "__main__":
    main()
