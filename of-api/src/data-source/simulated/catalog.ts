export const FEMALE_GIVEN_NAMES = [
  "María Fernanda", "Luisa Fernanda", "Ana María", "Valentina", "Daniela", "Laura Camila", "Paula Andrea",
  "Juliana", "Natalia", "Carolina", "Diana Marcela", "Sandra Milena", "Claudia Patricia", "Gloria Inés",
  "Martha Lucía", "Adriana", "Catalina", "Sofía", "Mariana", "Ángela María", "Lina Marcela", "Yolanda",
] as const;

export const MALE_GIVEN_NAMES = [
  "Juan Carlos", "Andrés Felipe", "Juan David", "Carlos Alberto", "Luis Fernando", "Jorge Enrique",
  "Santiago", "Sebastián", "Camilo Andrés", "Diego Alejandro", "Julián", "Óscar Iván", "Jhon Fredy",
  "Mauricio", "Alejandro", "Hernán Darío", "Germán", "Nicolás", "Felipe", "Jairo Alonso", "Wilson",
] as const;

export const SURNAMES = [
  "Rodríguez", "Gómez", "González", "Martínez", "García", "López", "Hernández", "Sánchez", "Ramírez",
  "Pérez", "Díaz", "Muñoz", "Rojas", "Moreno", "Jiménez", "Vargas", "Castro", "Gutiérrez", "Ospina",
  "Restrepo", "Zapata", "Cardona", "Giraldo", "Valencia", "Quintero", "Arango", "Mejía", "Henao",
  "Londoño", "Correa", "Ríos", "Osorio", "Castaño", "Patiño", "Montoya", "Salazar", "Cifuentes", "Bernal",
] as const;

export const CITIES = [
  { city: "Bogotá D.C.", department: "Bogotá D.C." },
  { city: "Medellín", department: "Antioquia" },
  { city: "Cali", department: "Valle del Cauca" },
  { city: "Barranquilla", department: "Atlántico" },
  { city: "Cartagena", department: "Bolívar" },
  { city: "Bucaramanga", department: "Santander" },
  { city: "Pereira", department: "Risaralda" },
  { city: "Manizales", department: "Caldas" },
  { city: "Cúcuta", department: "Norte de Santander" },
  { city: "Ibagué", department: "Tolima" },
  { city: "Santa Marta", department: "Magdalena" },
  { city: "Villavicencio", department: "Meta" },
  { city: "Pasto", department: "Nariño" },
  { city: "Montería", department: "Córdoba" },
  { city: "Armenia", department: "Quindío" },
  { city: "Envigado", department: "Antioquia" },
] as const;

export const MOBILE_PREFIXES = ["300", "301", "304", "310", "311", "312", "313", "314", "315", "316", "317", "318", "320", "321", "350"] as const;

export const LOAN_PRODUCTS = {
  FREE_INVESTMENT: { name: "Crédito de libre inversión", principal: [3_000_000, 80_000_000], term: [12, 72], rate: [17, 25] },
  PAYROLL: { name: "Crédito de libranza", principal: [5_000_000, 120_000_000], term: [24, 96], rate: [12, 19] },
  VEHICLE: { name: "Crédito de vehículo", principal: [20_000_000, 150_000_000], term: [36, 84], rate: [14, 22] },
} as const;

export const DEPOSIT_PRODUCTS = {
  SAVINGS: "Cuenta de ahorros",
  CHECKING: "Cuenta corriente",
  TERM_DEPOSIT: "CDT",
} as const;
