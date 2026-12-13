export function WindowFileIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8M3 8h9m6-6 1.1 3.9L23 7l-3.9 1.1L18 12l-1.1-3.9L13 7l3.9-1.1z" />
    </svg>
  );
}

export function PinnedFileIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6l3 3v2M11 3v4h3M6 12h4m-4 4h3" />
      <path d="m18 8 4 4m-3-3-1 4 2 3-3 1-4-4 1-3 3 2 2-3m-4 6-4 4" />
    </svg>
  );
}
