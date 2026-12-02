"use client"

/**
 * The Reports page's charts. recharts is the heaviest library on that page,
 * so the page loads this module with next/dynamic: the figures and tables
 * render first and the charts follow, instead of the whole page waiting on
 * the chart code.
 */
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  Legend,
  AreaChart,
  Area,
} from "recharts"
import { formatCurrency } from "@/lib/utils"

const COLORS = ['#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884d8', '#82ca9d', '#ffc658', '#ef4444', '#3b82f6', '#10b981']

const ugxThousands = (value: number) => `UGX ${value / 1000}k`

export function SalesTrendChart({ data }: { data: Array<{ date: string; total: number }> }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data}>
        <defs>
          <linearGradient id="colorTotal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.1} />
            <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="date"
          tickFormatter={(value) => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        />
        <YAxis tickFormatter={ugxThousands} />
        <Tooltip
          formatter={(value: number) => [formatCurrency(value), "Sales"]}
          labelFormatter={(label) => new Date(label).toLocaleDateString()}
        />
        <Area type="monotone" dataKey="total" stroke="#3b82f6" fillOpacity={1} fill="url(#colorTotal)" />
      </AreaChart>
    </ResponsiveContainer>
  )
}

/** A share-of-total pie, labelled by category. */
export function CategoryPieChart({
  data,
  dataKey,
  currency = true,
}: {
  data: Array<Record<string, unknown>>
  dataKey: string
  currency?: boolean
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie
          data={data}
          dataKey={dataKey}
          nameKey="category"
          cx="50%"
          cy="50%"
          outerRadius={80}
          label={({ category, percent }) => `${category} ${(percent * 100).toFixed(0)}%`}
        >
          {data.map((_, index) => (
            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
          ))}
        </Pie>
        {currency ? <Tooltip formatter={(value: number) => formatCurrency(value)} /> : <Tooltip />}
        <Legend />
      </PieChart>
    </ResponsiveContainer>
  )
}

export function PaymentMethodBarChart({ data }: { data: Array<Record<string, unknown>> }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="paymentMethod" />
        <YAxis tickFormatter={ugxThousands} />
        <Tooltip formatter={(value: number) => formatCurrency(value)} />
        <Bar dataKey="_sum.netAmount" name="Total Sales" fill="#10b981">
          {data.map((_, index) => (
            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

export function ProfitCostBarChart({ data }: { data: Array<Record<string, unknown>> }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="category" />
        <YAxis tickFormatter={ugxThousands} />
        <Tooltip formatter={(value: number) => formatCurrency(value)} />
        <Legend />
        <Bar dataKey="cost" name="Total Cost" fill="#ef4444" stackId="a" />
        <Bar dataKey="profit" name="Gross Profit" fill="#10b981" stackId="a" />
      </BarChart>
    </ResponsiveContainer>
  )
}
