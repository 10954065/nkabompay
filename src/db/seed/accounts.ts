/** Accounts that can sign in with the demo password. Everyone else has an unusable password. */
export const DEMO_ACCOUNTS = [
  { email: 'akosua@asantewaakitchen.com.gh', name: 'Akosua Mensah', role: 'Owner', lands: 'Merchant dashboard' },
  { email: 'kwabena@asantewaakitchen.com.gh', name: 'Kwabena Mensah', role: 'Second owner', lands: 'Merchant dashboard' },
  { email: 'finance@asantewaakitchen.com.gh', name: 'Ama Kyei', role: 'Finance', lands: 'Merchant dashboard' },
  { email: 'esi@asantewaakitchen.com.gh', name: 'Esi Mensah', role: 'Outlet manager, East Legon', lands: 'Mobile app' },
  { email: 'dev@asantewaakitchen.com.gh', name: 'Kwesi Owusu', role: 'Developer', lands: 'Developers' },
  { email: 'kwame.asare@nkabompay.com.gh', name: 'Kwame Asare', role: 'NkabomPay operations', lands: 'Operations console' },
] as const;
