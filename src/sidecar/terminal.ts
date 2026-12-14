// What a CLI printed, as its text: shared by the sign-ins, which read pages and codes out of terminal output.

/** Terminal output as its text: colours, cursor moves, title and link escapes (OSC 8) taken out. */
export function plainOf(text: string): string {
	return text
		.replace(/\u001B\][\s\S]*?(?:\u0007|\u001B\\)/g, "")
		.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "")
		.replace(/\u001B[@-Z\\-_]/g, "")
		.replace(/\r(?!\n)/g, "\n");
}
