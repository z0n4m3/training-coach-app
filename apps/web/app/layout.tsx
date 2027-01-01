import "./style.css";
export const metadata = {
  title: "Dziennik | Training Coach",
  description: "Twój tydzień treningowy",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="pl">
      <body>{children}</body>
    </html>
  );
}
