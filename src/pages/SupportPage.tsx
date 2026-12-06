import { startTour } from '../components/Tour';
import { Card, Page, PageHeader, btn } from '../components/kit';
import { SupportMessages } from '../components/SupportMessages';

const FAQS = [
  {
    question: 'How do I record a sale?',
    answer: 'Tap Sell. Scan a barcode or tap each product, choose how the customer paid, then tap Charge.',
  },
  {
    question: 'How do I add stock or fix a count?',
    answer: 'When a delivery arrives, go to Restock → Receive stock. To fix one product\'s count, go to Products and tap Change stock.',
  },
  {
    question: 'How do I invite a staff member?',
    answer: 'Go to More → Staff and tap Invite staff. They get access when they sign in with that email.',
  },
  {
    question: 'How do I confirm a transfer or POS payment?',
    answer: 'Go to More → Customer payments. Under Payments to check, tap Confirm once the money shows in your bank or POS alert, or Reject if it didn\'t arrive.',
  },
  {
    question: 'How do I change my store details or subscription?',
    answer: 'Go to More → Settings to change your store details, or More → Subscription to change your plan.',
  },
];

export default function SupportPage() {
  return (
    <Page width="form">
      <PageHeader title="Support" subtitle="Message the team, or find a quick answer below" actions={<button type="button" className={btn('outline')} onClick={startTour}>Take the tour</button>} />

      <SupportMessages fallbackEmail="mercuriusmerchandise@gmail.com" />

      <Card padded={false} className="overflow-hidden">
        <h2 className="m-0 px-4 pb-3 pt-4 text-[15px] font-semibold text-ink sm:px-5">Frequently asked questions</h2>
        <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
          {FAQS.map((faq) => (
            <li key={faq.question} className="px-4 py-3.5 sm:px-5">
              <p className="m-0 text-sm font-semibold text-ink">{faq.question}</p>
              <p className="m-0 mt-1 text-[13px] leading-5 text-ink-2">{faq.answer}</p>
            </li>
          ))}
        </ul>
      </Card>
    </Page>
  );
}
