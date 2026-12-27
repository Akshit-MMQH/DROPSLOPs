import { getApiHealth } from "../api-health";

export const dynamic = "force-dynamic";

export default async function Home() {
  const health = await getApiHealth();
  return (
    <main>
      <h1>DROPSLOP</h1>
      <p>API: {health?.status ?? "unreachable"}</p>
      <ul>
        {Object.entries(health?.checks ?? {}).map(([name, status]) => (
          <li key={name}>
            {name}: {status}
          </li>
        ))}
      </ul>
    </main>
  );
}
